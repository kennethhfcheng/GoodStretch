#!/usr/bin/env python3
"""End-to-end verification for GoodStretch v5 assets, PWA build, JS syntax and release packaging."""

import argparse
from array import array
import base64
from copy import deepcopy
from graphlib import TopologicalSorter
import hashlib
import json
import re
from pathlib import Path
import os
import shutil
from statistics import correlation
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from PIL import Image

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT_DIR, "tools"))
import build_web  # noqa: E402
import build_release  # noqa: E402
import build_apk  # noqa: E402
import audio_phrases  # noqa: E402


def verify_icons():
    for sz in (192, 512):
        ip = os.path.join(ROOT_DIR, "dist", "icons", f"icon-{sz}.png")
        assert os.path.exists(ip), f"Missing {ip}"
        im = Image.open(ip)
        assert im.size == (sz, sz), f"Icon {ip} size mismatch {im.size}"
    og = os.path.join(ROOT_DIR, "dist", "icons", "social-preview.png")
    assert os.path.exists(og), f"Missing {og}"
    assert Image.open(og).size == (1200, 630), f"OG preview size mismatch {Image.open(og).size}"
    print("[PASS] 192/512 PNG icons and 1200x630 social preview verified.")


def check_audio_timing(manifest):
    phrases = audio_phrases.lines()
    assert manifest["sourceHash"] == audio_phrases.source_hash(phrases), "Stale audio script"
    assert len(phrases) == 43
    for name, pack in manifest["voices"].items():
        assert list(pack["cues"]) == list(phrases)
        assert pack["playbackRate"] == 1, "Unexpected sprite rate change"
        limit = 122 if name.startswith("yue") else 104
        assert 0 < pack["duration"] <= limit, "Voice duration out of range"
        previous = -.10
        for key, cue in pack["cues"].items():
            assert previous + .10 - 1e-9 <= cue["start"] < cue["end"] <= pack["duration"], f"Invalid cue {key}"
            previous = cue["end"]
        # Auto changes sides after three seconds, including the initial chime.
        switch = pack["cues"]["switch_sides"]
        assert .35 + (switch["end"] - switch["start"]) / pack["playbackRate"] <= 2.75 + 1e-9, "Late switch"
    music = manifest["music"]
    assert .1 <= music["loopStart"] < music["loopEnd"] <= music["duration"] - .1, "Invalid loop guards"
    assert music["loopEnd"] - music["loopStart"] == 48


def check_audio_size(voice_bytes, music_bytes, manifest_bytes):
    assert voice_bytes <= 1_570_000, "Voice budget exceeded"
    assert music_bytes <= 410_000, "Music exceeds 410 KB"
    total = voice_bytes + music_bytes + manifest_bytes
    assert total <= 1_980_000, "Audio budget exceeded"
    return total


def verify_audio_mutations():
    original = json.loads((build_web.DIST / "audio/manifest.json").read_text("utf8"))
    case = unittest.TestCase()
    bad = deepcopy(original)
    pack = bad["voices"]["yue-m"]
    pack["cues"]["move_U04"]["end"] = pack["duration"] + .01
    with case.assertRaisesRegex(AssertionError, "Invalid cue"):
        check_audio_timing(bad)
    bad = deepcopy(original)
    pack = bad["voices"]["yue-f"]
    pack["cues"]["exhale"]["start"] = pack["cues"]["inhale"]["end"] + .099
    with case.assertRaisesRegex(AssertionError, "Invalid cue"):
        check_audio_timing(bad)
    for field, value, message in [("duration", 123, "Voice duration"), ("playbackRate", .91, "sprite rate")]:
        bad = deepcopy(original)
        bad["voices"]["yue-m"][field] = value
        with case.assertRaisesRegex(AssertionError, message):
            check_audio_timing(bad)
    bad = deepcopy(original)
    bad["music"]["loopStart"] = .09
    with case.assertRaisesRegex(AssertionError, "Invalid loop guards"):
        check_audio_timing(bad)
    with case.assertRaisesRegex(AssertionError, "Stale audio script"):
        check_audio_timing({**original, "sourceHash": "0" * 64})
    for sizes in [(1_570_001, 1, 1), (1, 410_001, 1), (1_570_000, 410_000, 1)]:
        with case.assertRaises(AssertionError):
            check_audio_size(*sizes)


def verify_audio():
    root = build_web.DIST
    manifest = json.loads((root / "audio/manifest.json").read_text("utf8"))
    worker = (root / "sw.js").read_text("utf8")
    assert "audio/manifest.json" in worker
    assert json.loads(re.search(r"const AUDIO_ASSETS = (.*?);", worker)[1]) == list(build_web.AUDIO[1:])
    assert set(build_web.AUDIO) <= set(build_apk.web_bundle_files())
    assert set(manifest["voices"]) == {"en-f", "en-m", "yue-f", "yue-m"}
    check_audio_timing(manifest)

    def verify_track(track, filename):
        assert track["file"] == filename
        path = root / "audio" / filename
        data = path.read_bytes()
        assert track["bytes"] == len(data), f"Wrong byte length for {filename}"
        assert data and hashlib.sha256(data).hexdigest() == track["sha256"], filename
        if shutil.which("ffmpeg"):
            channels = 2 if "loopStart" in track else 1
            pcm = subprocess.check_output(["ffmpeg", "-v", "error", "-i", str(path), "-ac", str(channels),
                                           "-ar", "24000", "-f", "s16le", "-"])
            assert abs(len(pcm) / (48000 * channels) - track["duration"]) < .001, f"Wrong duration for {filename}"
            if channels == 2:
                # Compare phase-aligned guard copies before the runtime blend.
                samples = array("h", pcm)
                if sys.byteorder == "big":
                    samples.byteswap()
                start, end = (round(track[k] * 24000) for k in ("loopStart", "loopEnd"))
                for ch in (0, 1):
                    head = samples[2*(start-2400)+ch:2*start:2]
                    tail = samples[2*(end-2400)+ch:2*end:2]
                    assert correlation(head, tail) > .995, f"Music seam mismatch on channel {ch}"
                    blend = [a + (b-a)*i/(len(tail)-1) for i,(a,b) in enumerate(zip(tail,head))]
                    assert correlation(head, blend) > .999, f"Blended seam mismatch on channel {ch}"
        return len(data)

    size = 0
    for name, pack in manifest["voices"].items():
        size += verify_track(pack, f"voice-{name}.mp3")
    music = manifest["music"]
    music_size = verify_track(music, "zen-loop.mp3")
    size = check_audio_size(size, music_size, (root / "audio/manifest.json").stat().st_size)
    print(f"[PASS] 4 voice packs with 43 cues each, music loop and SHA-256 verified ({size:,} bytes).")


def verify_pwa_and_js():
    manifest = json.loads(open(os.path.join(ROOT_DIR, "dist", "manifest.json"), encoding="utf-8").read())
    assert manifest["name"] == "GoodStretch - Stretching & Mobility" and manifest["short_name"] == "GoodStretch"
    assert len(manifest.get("icons", [])) >= 2, "manifest.json must include 192 and 512 PNG icons"
    assert os.path.exists(os.path.join(ROOT_DIR, "dist", "sw.js")), "Missing sw.js"

    html_path = os.path.join(ROOT_DIR, "dist", "index.html")
    html_sz = os.path.getsize(html_path)
    assert html_sz < 300_000, f"index.html bloated: {html_sz} bytes"
    html = open(html_path, encoding="utf-8").read()
    assert "<title>GoodStretch \u00b7 Stretching &amp; Mobility</title>" in html
    assert 'property="og:image"' in html and 'name="twitter:card" content="summary_large_image"' in html
    root = build_web.DIST
    policy = build_web.content_policy(html)
    assert f'http-equiv="Content-Security-Policy" content="{policy}"' in html
    assert policy.count("'sha256-") == 2
    for code in re.findall(r"<script>(.*?)</script>", html, re.S):
        assert base64.b64encode(hashlib.sha256(code.encode()).digest()).decode() in policy
    for closing in ("</script>", "</StYlE >"):
        with unittest.TestCase().assertRaises(ValueError):
            build_web.check_bundle(closing)
    worker = (root / "sw.js").read_text("utf-8")
    assert not (root / "art").exists() and not list(root.rglob("*-form.webp"))
    assets = json.loads(re.search(r"const MOTION_ASSETS = (.*?);", worker)[1])
    clips = json.loads((root / "motion/manifest.json").read_text("utf8"))
    assert assets == build_web.motion_assets.media_paths(clips)
    assert "notices.js" in html and "notices.js" in worker
    assert "await installShell(cache, requests)" in worker
    assert manifest["theme_color"] == manifest["background_color"] == "#F4F6F9"
    print("[PASS] Motion inventory, offline notices and launch colors verified.")
    bundled, inputs = build_web.bundle_scripts()
    assert bundled in html, "Stale index.html. Run python tools/build_web.py"
    sample, _ = build_web.esbuild("", source="function x(){return /*a\nb*/ 3}\nif (x() !== undefined || !/a  b/.test('a  b')) throw Error()")
    subprocess.run(["node", "-e", sample], check=True)
    assert "manifest.json" in html and "StretchAnimator" not in html and "motion/player.js" in html and 'type="file"' not in html
    assert "skiProgram" in html and "postureProgram" in html and "youtube-nocookie.com/embed/" in html and "strict-origin-when-cross-origin" in html

    data = json.loads(open(os.path.join(ROOT_DIR, "web/data/exercises.json"), encoding="utf-8").read())
    assert data["appVersion"] == "5.0.0"
    assert data["updateRepo"] == "kennethhfcheng/GoodStretch"
    assert 'MOTION_CACHE = "goodstretch-motion-v' in worker
    # The entry graph replaces the former script-order contract. Exclude the classic player.
    sources = {p.relative_to(ROOT_DIR).as_posix(): p.read_text("utf-8")
               for p in build_web.SRC.rglob("*.js") if p != build_web.SRC / "ui/motion-player.js"}
    assert set(inputs) == set(sources), "Missing application module or unexpected bundled dependency"
    assert all(meta.get("format") == "esm" for meta in inputs.values()), "Application sources must be ES modules"
    graph = TopologicalSorter()
    for name, meta in inputs.items():
        graph.add(name, *(edge["path"] for edge in meta["imports"]))
    graph.prepare()  # A cycle would make initialization depend on module evaluation order.
    assert html.count("window.APP_DATA = ") == 1
    source = "\n".join(sources.values())
    for hook in ("HandleBack", "PauseMedia", "UpdateEvent", "T", "Hud"):
        assert "window.__goodstretch" + hook in bundled
    assert "window.nativeBridge" in bundled
    assert "__goodstretchResumeMedia" in (root / "motion/player.js").read_text("utf-8")
    for feature in ("solvePlates(", "buildWarmupRamp(", "buildRepMaxTable(", "downsampleSeries(",
                    "smoothSvgPath(", "nativeBridge.scheduleTimer(", "nativeBridge.cancelTimer(",
                    "safetyAck", "tracking_only"):
        assert feature in source, feature
    assert f'CACHE_NAME = "goodstretch-v{data["appVersion"]}"' in (root / "sw.js").read_text("utf-8")
    assert "ctx.fillText(code," not in html
    for path in build_web.SRC.rglob("*.js"):
        source = path.read_text("utf-8")
        assert not re.search(r'>[^<$\n]*\b[ESU]\d{2}\b[^<$\n]*<', source), f"Internal exercise label in {path}"
    assert len(data["exercises"]) == 22, f"Expected 22 exercises, got {len(data['exercises'])}"
    for code, ex in data["exercises"].items():
        assert 0 < len(ex.get("cueShort", "").strip()) <= 60, code
        assert not re.search(r"\b[ESU]\d{2}\b", ex["cueShort"] + " " + ex["name"])
        assert not ex.get("video") or ex["video"].get("id"), f"Invalid video for {code}"
    assert len(data.get("skiProgram", {}).get("phases", [])) == 3, "Expected 3 ski prep phases"
    assert len(data.get("postureProgram", {}).get("moves", [])) == 4, "Expected 4 desk posture moves"

    for folder in (build_web.SRC, root):
        for js_path in folder.rglob("*.js"):
            js_name = js_path.name
            res = subprocess.run(["node", "--check", js_path], capture_output=True, text=True)
            assert res.returncode == 0, f"JS syntax error in {js_name}: {res.stderr}"
    for script in re.findall(r"<script>(.*?)</script>", html, re.S):
        subprocess.run(["node", "--check"], input=script.encode("utf-8"), check=True)
    print(f"[PASS] index.html ({html_sz / 1024:.1f} KB), manifest.json, sw.js, and JS syntax verified.")


def verify_bright_media():
    motion = build_web.motion_assets
    clips = motion.manifest(build_web.ROOT, build_web.DIST)
    assert clips == motion.manifest(build_web.ROOT)
    paths = motion.media_paths(clips)
    for prefix in ("", "female/", "bright/", "female/bright/"):
        for suffix in motion.MEDIA.values():
            expected = {f"motion/{prefix}{key}{suffix}" for key in motion.SCHEDULE}
            assert len(expected) == 23 and expected.issubset(paths)
    assert len(paths) == 184
    with tempfile.TemporaryDirectory() as directory:
        base = Path(directory)
        shutil.copytree(build_web.DIST / "motion", base / "motion")
        for name in ("bright/E02.mp4", "female/bright/E02-poster.webp"):
            path = base / "motion" / name
            path.write_bytes(b"corrupt")
            with unittest.TestCase().assertRaisesRegex(ValueError, re.escape(name)):
                motion.manifest(build_web.ROOT, base)
            path.unlink()
            with unittest.TestCase().assertRaises(FileNotFoundError):
                motion.manifest(build_web.ROOT, base)
            shutil.copyfile(build_web.DIST / "motion" / name, path)
    print("[PASS] All 92 clips and 92 posters match registry hashes. Missing or corrupt Bright media rejected.")


def verify_distribution():
    dist = build_web.DIST
    files = set(build_apk.web_bundle_files())
    assert {"locales/zh-Hant.js", "motion/player.js", "motion/manifest.json"} <= files
    assert "sw.js" not in files and not any("prescriptions" in path for path in files)
    assert sum(path.endswith(".mp4") for path in files) == 92
    assert sum(path.endswith("-poster.webp") for path in files) == 92
    web_only = {"sw.js", *build_web.WEB_ASSETS}
    assert {p.relative_to(dist).as_posix() for p in dist.rglob("*") if p.is_file()} == files | web_only
    with tempfile.TemporaryDirectory() as directory:
        temp = Path(directory)
        build_web.render(temp)
        for path in files | web_only:
            assert (dist / path).read_bytes() == (temp / path).read_bytes(), f"Stale dist/{path}"
        dest = temp / "staged"
        res = temp / "res"
        shutil.copytree(build_apk.RES_DIR, res)
        with patch.object(build_apk, "ASSETS_DIR", dest), patch.object(build_apk, "RES_DIR", res):
            build_apk.stage_assets()
        assert {p.relative_to(dest).as_posix() for p in dest.rglob("*") if p.is_file()} == files
        for name in files:
            assert (dest / name).read_bytes() == (dist / name).read_bytes(), name
    print(f"[PASS] Reproducible distribution and {len(files)} byte-identical staged Android files.")


def verify_security():
    case = unittest.TestCase()
    root = Path(ROOT_DIR)
    ignore_text = (root / ".gitignore").read_text("utf-8")
    for pattern in ("*.jks", "*.keystore", "*.pem", "*.key", "android/keystore.properties"):
        assert pattern in ignore_text
    for phrase in ("MIT License", "CC BY-SA 4.0", "art/*.webp"):
        assert phrase in (root / "LICENSE").read_text("utf-8")
    notices = (root / "THIRD_PARTY_NOTICES.md").read_text("utf-8")
    build_apk.check_notices(root)
    for doc in (notices, (root / "LICENSE").read_text("utf-8")):
        assert not re.search(r"ACTION\s+REQUIRED", doc, re.I), "Unresolved license review"
        assert "Google Gemini image generation on 2026-12-27" in doc and "CC0 1.0 Universal" in doc
    for phrase in ("Gauthier Kervyn", "Kousaku Okubo / DBCLS", "CC0 1.0", "BodyParts3D, © The Database Center for Life Science licensed under CC Attribution 4.0 International", "Apache-2.0"):
        assert phrase in notices
    for job in ("ci", "pages", "release"):
        yaml = (root / f".github/workflows/{job}.yml").read_text("utf8")
        assert "persist-credentials: false" in yaml
        assert all(step in yaml for step in ("npm ci", "npm run build", "npm test", "npm run verify"))
        if job == "pages":
            assert "path: dist" in yaml
        pins = re.findall(r"uses: (\S+)", yaml)
        assert pins and all(re.fullmatch(r"[\w/-]+@[0-9a-f]{40}", pin) for pin in pins)
    workflow = (root / ".github/workflows/release.yml").read_text("utf-8")
    build, publish = workflow.split("\n  publish:")
    assert "contents: write" not in build and "contents: write" in publish and "secrets." not in publish
    assert 'persist-credentials: false' in build and '--notes="$RELEASE_NOTES"' in build
    assert "update-manifest.json.sig" in publish
    assert "python tools/build_apk.py --require-release-signing" in build
    assert "python tools/build_release.py --require-release-signing --require-apk" in build
    for repo in ("./repo", "owner/..", "owner/repo&", "owner/repo\n"):
        with case.assertRaises(ValueError):
            build_apk.validate_repo(repo)
    with case.assertRaises(ValueError):
        build_release.build_release(tag="v5.0.0/other")
    with patch.dict(os.environ, {"GOODSTRETCH_UPDATE_PUBLIC_KEY":"","GOODSTRETCH_UPDATE_PRIVATE_KEY":""}):
        with case.assertRaises(ValueError):
            build_apk.update_keys()
    with tempfile.TemporaryDirectory() as directory:
        with case.assertRaises(FileNotFoundError):
            build_release.build_release(apk_path=Path(directory)/"missing.apk", require_release_signing=True)
    for output in ("Signer #1 certificate DN: CN=Android Debug", "Signer #1 certificate DN: CN=Release"):
        with patch.object(build_apk.subprocess, "run", return_value=subprocess.CompletedProcess([],0,stdout=output)):
            with case.assertRaises((ValueError,RuntimeError)):
                build_apk.verify_signature("sample.apk", True)
    print("[PASS] Release pins, signing guards and bundled license notices verified.")


def verify_release_packager():
    import zipfile
    tmp_dir = Path(tempfile.mkdtemp(prefix="goodstretch_release_test_"))
    try:
        manifest = build_release.build_release(
            tag="v5.0.0",
            notes="Verification dry run",
            out_dir=tmp_dir,
            apk_path=tmp_dir / "absent.apk",
            require_apk=False,
        )
        assert manifest["schema"] == "goodstretch.update.v1"
        base = "https://github.com/kennethhfcheng/GoodStretch/releases/download/v5.0.0/"
        assert manifest["ota"]["url"] == base + "goodstretch-ota.zip"
        if "apk" in manifest:
            assert manifest["apk"]["url"] == base + "GoodStretch.apk"
            assert build_release.sha256_file(tmp_dir / "GoodStretch.apk") == manifest["apk"]["sha256"]
        assert manifest["version"] == "5.0.0"
        assert manifest["versionCode"] == 500
        assert manifest["minNativeVersionCode"] == 500
        assert len(manifest["bundleHash"]) == 32
        ota_zip = tmp_dir / "goodstretch-ota.zip"
        assert ota_zip.is_file()
        assert build_release.sha256_file(ota_zip) == manifest["ota"]["sha256"]
        with zipfile.ZipFile(ota_zip) as zf:
            assert zf.testzip() is None
            assert sorted(zf.namelist()) == sorted(manifest["ota"]["files"].keys())
            expected = build_apk.web_bundle_files()
            assert sorted(zf.namelist()) == expected
            assert "index.html" in expected and "sw.js" not in expected
            for name in expected:
                payload = zf.read(name)
                assert payload == (build_web.DIST / name).read_bytes(), name
                assert manifest["ota"]["files"][name] == hashlib.sha256(payload).hexdigest(), name
            assert zf.read("motion/LICENSES.txt") == (build_web.DIST / "motion/LICENSES.txt").read_bytes()
        sums = (tmp_dir / "SHA256SUMS.txt").read_text("utf-8")
        assert "goodstretch-ota.zip" in sums and "update-manifest.json" in sums
        if shutil.which("openssl"):
            private = subprocess.check_output(["openssl","genpkey","-algorithm","EC","-pkeyopt","ec_paramgen_curve:prime256v1"])
            public = subprocess.check_output(["openssl","pkey","-pubout","-outform","DER"], input=private)
            pem = tmp_dir / "public.pem"
            pem.write_bytes(subprocess.check_output(["openssl","pkey","-pubout"], input=private))
            with patch.dict(os.environ, {"GOODSTRETCH_UPDATE_PRIVATE_KEY":private.decode(),
                                         "GOODSTRETCH_UPDATE_PUBLIC_KEY":base64.b64encode(public).decode()}):
                build_release.build_release(out_dir=tmp_dir, apk_path=tmp_dir / "absent.apk")
            sig = tmp_dir / "update-manifest.json.sig"
            assert sig.name in (tmp_dir / "SHA256SUMS.txt").read_text()
            signed = tmp_dir / "update-manifest.json"
            verify = ["openssl","dgst","-sha256","-verify",pem,"-signature",sig,signed]
            subprocess.run(verify, check=True, capture_output=True)
            signed.write_bytes(signed.read_bytes()+b" ")
            assert subprocess.run(verify, capture_output=True).returncode != 0
            print("[PASS] ECDSA P-256 verifies exact manifest bytes and detects a one-byte change.")
        else:
            print("[SKIP] OpenSSL unavailable for signed manifest round trip.")
        print(f"[PASS] Release packager manifest, deterministic OTA zip ({len(manifest['ota']['files'])} files) and SHA256SUMS verified.")
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


class Verification(unittest.TestCase):
    test_audio = staticmethod(verify_audio)
    test_audio_mutations = staticmethod(verify_audio_mutations)
    test_security = staticmethod(verify_security)
    test_bright_media = staticmethod(verify_bright_media)
    test_assets = staticmethod(verify_icons)
    test_distribution = staticmethod(verify_distribution)
    test_pwa = staticmethod(verify_pwa_and_js)
    test_release = staticmethod(verify_release_packager)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt-json", type=Path, help="Optional machine-readable test counts")
    args = parser.parse_args()
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(Verification)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if args.receipt_json:
        errors, failed = len(result.errors), len(result.failures)
        counts = dict(total=result.testsRun, passed=result.testsRun - errors - failed,
                      failed=failed, errors=errors)
        args.receipt_json.write_text(json.dumps(counts), encoding="utf-8")
    if not result.wasSuccessful():
        sys.exit(1)
    print("ALL VERIFICATION CHECKS PASSED.")
