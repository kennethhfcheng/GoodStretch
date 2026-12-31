#!/usr/bin/env python3
"""End-to-end verification for GoodStretch v5 assets, PWA build, JS syntax and release packaging."""

import argparse
from array import array
import base64
from concurrent.futures import ThreadPoolExecutor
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


DAY_ONE = ("shared", "ex_E02", "ex_E04", "ex_E05", "ex_E06", "ex_E07", "ex_E10")
MUSIC_HASH = "da44a82ef2a1763a1c5df32d4899e7133ec4e5d12193869a856ef021e7128ab6"
SYMMETRIC_SETUP = {"E07", "E09"}


def check_audio_timing(manifest):
    phrases = audio_phrases.lines()
    assert manifest["sourceHash"] == audio_phrases.source_hash(phrases), "Stale audio script"
    groups = audio_phrases.shards(phrases)
    shared = ("begin begin_left switch_sides switch_right halfway_routine left_3 left_2 last_stretch "
              "rest_15 rest_20 rest_30 rest_generic set_2_2 set_2_3 set_3_3 release complete preview").split()
    for pool, size in (("inhale", 4), ("exhale", 4), ("halfway", 3), ("left_10s", 3)):
        shared.extend(f"{pool}_{n+1}" for n in range(size))
    assert len(phrases) == 83 and len(groups) == 23 and groups["shared"] == shared
    for code in build_web.EXERCISES:
        expected = [f"setup_{code}", f"form_{code}"]
        if code == "S03":
            expected.insert(1, "setup_S03_ankle")
        if code == "E11":
            expected.append("form_E11_full_reach")
        if code in {"E01", "E03", "E06", "S03", "S04"}:
            expected.append(f"mid_{code}")
        assert groups["ex_" + code] == expected
    assert set(manifest["voices"]) == {"en-f", "en-m", "yue-f", "yue-m"}
    for name, pack in manifest["voices"].items():
        if name.startswith("en"):
            assert pack["voice"] == "Kokoro-v1.0-int8"
            assert pack["weights"] == ({"af_nicole": .6, "af_heart": .4} if name == "en-f" else {"am_echo": .74, "af_nicole": .26})
            assert pack["speed"] == (.89 if name == "en-f" else .86)
        else:
            assert pack["voice"] == ("zh-HK-HiuGaaiNeural" if name == "yue-f" else "zh-HK-WanLungNeural")
            assert pack["rate"] == ("-10%" if name == "yue-f" else "-25%")
            assert pack["pitch"] == ("-2Hz" if name == "yue-f" else "-1Hz")
        assert pack["tempo"] == pack["playbackRate"] == 1, "Unexpected sprite rate change"
        files = pack["shards"]
        assert list(files) == list(groups)
        assert abs(sum(x["duration"] for x in files.values()) - pack["duration"]) < .000001
        assert sum(x["bytes"] for x in files.values()) == pack["bytes"]
        lengths = {}
        for group, keys in groups.items():
            shard = files[group]
            filename = f"shared-{name}.mp3" if group == "shared" else f"ex-{name}-{group[3:]}.mp3"
            assert shard["file"] == filename
            assert list(shard["cues"]) == keys
            previous = -.10
            for key, cue in shard["cues"].items():
                assert previous + .10 - 1e-9 <= cue["start"] < cue["end"] <= shard["duration"], f"Invalid cue {key}"
                previous = cue["end"]
                lengths[key] = cue["end"] - cue["start"]
        assert lengths["switch_sides"] <= 4.5 + 1e-9, "Late switch"
        for key, duration in lengths.items():
            if key.startswith("setup_"):
                assert duration <= 13.5 + 1e-9, f"Late setup {key}"
            if key.startswith("form_"):
                side = lengths["begin_left"] + .46 if key.split("_")[1] in SYMMETRIC_SETUP else 0
                # These bilateral sets last at least 30 s, so even their
                # earliest halfway reminder is 15 s in. Unit tests replay
                # each actual prescription at three timer cadences.
                window = 15 if key.split("_")[1] in {"E07", "E09", "E11", "E12"} else 10
                assert .35 + duration + side + .35 <= window, f"Late opening {key}"
            if key.startswith(("inhale_", "exhale_")):
                assert duration <= (2.4 if key.startswith("inhale_") else 3.8) + 1e-9, f"Late breath {key}"
    music = manifest["music"]
    assert music["sha256"] == MUSIC_HASH and music["bytes"] == 400_749
    assert .1 <= music["loopStart"] < music["loopEnd"] <= music["duration"] - .1, "Invalid loop guards"
    assert music["loopEnd"] - music["loopStart"] == 48


def check_pack_size(name, size, seconds, day_one):
    assert 0 < size <= 2_500_000, name
    assert 0 < seconds <= 620, name
    assert 0 < day_one <= 1_650_000


def check_audio_size(voice_bytes, music_bytes, manifest_bytes):
    assert voice_bytes <= 9_400_000, "Voice budget exceeded"
    assert music_bytes <= 410_000 and manifest_bytes <= 80_000
    total = voice_bytes + music_bytes + manifest_bytes
    assert total <= 9_890_000, "Audio budget exceeded"
    return total


def verify_audio_mutations():
    original = json.loads((build_web.DIST / "audio/manifest.json").read_text("utf8"))
    case = unittest.TestCase()
    for fault in ("missing", "duplicate", "extra", "reordered", "gap", "interval", "wrong", "script",
                  "speed", "rate", "duration", "bytes", "loop", "switch", "setup", "voice", "tempo", "inhale", "exhale"):
        bad = deepcopy(original)
        pack = bad["voices"]["yue-m"]
        files = pack["shards"]
        shared = files["shared"]["cues"]
        if fault == "missing":
            del shared["preview"]
        elif fault == "duplicate":
            files["ex_E01"]["cues"]["release"] = shared["release"]
        elif fault == "extra":
            shared["unknown"] = shared["release"]
        elif fault == "reordered":
            shared["begin"] = shared.pop("begin")
        elif fault == "gap":
            shared["inhale_2"]["start"] = shared["inhale_1"]["end"] + .099
        elif fault == "interval":
            files["ex_U04"]["cues"]["form_U04"]["end"] = float("nan")
        elif fault == "wrong":
            files["ex_E02"], files["ex_E03"] = files["ex_E03"], files["ex_E02"]
        elif fault == "script":
            bad["sourceHash"] = "0"*64
        elif fault == "speed":
            pack["playbackRate"] = .91
        elif fault == "tempo":
            pack["tempo"] = 1.01
        elif fault == "rate":
            pack["rate"] = "-29%"
        elif fault == "duration":
            pack["duration"] += .1
        elif fault == "bytes":
            files["shared"]["bytes"] += 1
        elif fault == "loop":
            bad["music"]["loopStart"] = .09
        elif fault == "voice":
            pack["voice"] = "en-US"
        else:
            # Move later offsets too, so the timing gate alone rejects this cue.
            group, key, duration = {
                "switch": ("shared", "switch_sides", 4.501),
                "setup": ("ex_E02", "setup_E02", 13.501),
                "inhale": ("shared", "inhale_1", 2.401),
                "exhale": ("shared", "exhale_1", 3.801),
            }[fault]
            delta = 0
            for cue_key, cue in files[group]["cues"].items():
                cue["start"] += delta
                if cue_key == key:
                    delta = duration - (cue["end"] - cue["start"])
                cue["end"] += delta
            files[group]["duration"] += delta
            pack["duration"] += delta
        with case.assertRaises(AssertionError, msg=fault):
            check_audio_timing(bad)
    for name in original["voices"]:
        caps = [2_500_000, 620, 1_650_000]
        check_pack_size(name, *caps)
        for i in range(3):
            sizes = caps.copy()
            sizes[i] += 1
            with case.assertRaises(AssertionError):
                check_pack_size(name, *sizes)
    caps = [9_400_000, 410_000, 80_000]
    assert check_audio_size(*caps) == 9_890_000
    for i in range(3):
        sizes = caps.copy()
        sizes[i] += 1
        with case.assertRaises(AssertionError):
            check_audio_size(*sizes)
    with case.assertRaisesRegex(AssertionError, "Voice budget"):
        check_audio_size(4*2_350_001, 400_749, 41_000)


def verify_audio():
    root = build_web.DIST
    manifest = json.loads((root / "audio/manifest.json").read_text("utf8"))
    worker = (root / "sw.js").read_text("utf8")
    assert "audio/manifest.json" in worker and "installShell(audio" not in worker
    assert worker.count("cacheable(response)") == 4
    for folder in (build_web.ROOT / "assets/audio", root / "audio"):
        assert {"audio/" + p.name for p in folder.glob("*.mp3")} == set(build_web.AUDIO[1:])
    assert json.loads(re.search(r"const AUDIO_ASSETS = (.*?);", worker)[1]) == list(build_web.AUDIO[1:])
    assert set(build_web.AUDIO) <= set(build_apk.web_bundle_files())
    assert set(manifest["voices"]) == {"en-f", "en-m", "yue-f", "yue-m"}
    check_audio_timing(manifest)

    def verify_level(item):
        label, samples = item
        cmd = ["ffmpeg", "-hide_banner", "-nostats", "-f", "s16le", "-ar", "24000", "-ac", "1",
               "-i", "-", "-af", "loudnorm=print_format=json", "-f", "null", "-"]
        scan = subprocess.run(cmd, input=samples, stderr=subprocess.PIPE, check=True).stderr.decode()
        level = float(json.JSONDecoder().raw_decode(scan[scan.index("{"):])[0]["input_i"])
        # Allow the same 0.4 LUFS of codec headroom below HiuGaai's new target.
        minimum = -20.5 if "-yue-f" in label else -20.1
        assert minimum <= level <= -18.0, f"{label} at {level} LUFS"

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
            if channels == 1:
                with ThreadPoolExecutor(max_workers=4) as pool:
                    list(pool.map(verify_level, (
                        (f"{filename}/{key}", pcm[2*round(c["start"]*24000):2*round(c["end"]*24000)])
                        for key, c in track["cues"].items())))
            else:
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
        files = pack["shards"]
        voice_bytes = sum(verify_track(track, track["file"]) for track in files.values())
        day_one = sum(files[group]["bytes"] for group in DAY_ONE)
        day_one += manifest["music"]["bytes"] + (root / "audio/manifest.json").stat().st_size
        check_pack_size(name, voice_bytes, pack["duration"], day_one)
        size += voice_bytes
    music = manifest["music"]
    music_size = verify_track(music, "zen-loop.mp3")
    size = check_audio_size(size, music_size, (root / "audio/manifest.json").stat().st_size)
    print(f"[PASS] 4 voice packs with 83 cues and 23 shards each, music loop and SHA-256 verified ({size:,} bytes).")


def verify_pwa_and_js():
    manifest = json.loads(open(os.path.join(ROOT_DIR, "dist", "manifest.json"), encoding="utf-8").read())
    assert manifest["name"] == "GoodStretch - Stretching & Mobility" and manifest["short_name"] == "GoodStretch"
    assert len(manifest.get("icons", [])) >= 2, "manifest.json must include 192 and 512 PNG icons"
    assert os.path.exists(os.path.join(ROOT_DIR, "dist", "sw.js")), "Missing sw.js"

    html_path = os.path.join(ROOT_DIR, "dist", "index.html")
    html_sz = os.path.getsize(html_path)
    assert html_sz < 300_000, f"index.html bloated: {html_sz} bytes"
    html = open(html_path, encoding="utf-8").read()
    assert "<title>GoodStretch \u00b7 Lower-Back, Hip &amp; Desk Mobility App</title>" in html
    assert 'rel="canonical"' in html and 'href="llms.txt"' in html and 'hreflang="zh-Hant"' in html
    assert '<script type="application/ld+json">' in html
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
    web_only = {"sw.js", *build_web.WEB_ASSETS, *build_web.DISCOVERY_FILES}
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


def verify_discovery():
    import xml.etree.ElementTree as ET
    dist = build_web.DIST
    robots = (dist / "robots.txt").read_text("utf-8")
    for bot in ("OAI-SearchBot", "Claude-SearchBot", "PerplexityBot", "Googlebot", "Bingbot"):
        assert f"User-agent: {bot}" in robots, f"Missing crawler rule for {bot}"
    assert "Sitemap:" in robots
    sitemap = ET.fromstring((dist / "sitemap.xml").read_text("utf-8"))
    locs = [el.text for el in sitemap.iter("{http://www.sitemaps.org/schemas/sitemap/0.9}loc")]
    assert len(locs) == 5 and any(loc.endswith("/lower-back-hip-unwind/") for loc in locs)
    llms = (dist / "llms.txt").read_text("utf-8")
    llms_full = (dist / "llms-full.txt").read_text("utf-8")
    assert "Not a medical device" in llms and "?routine=unwind" in llms
    assert len(llms_full) > len(llms) and "?move=E01" in llms_full and "?move=S06" in llms_full
    catalog = json.loads((dist / "catalog.json").read_text("utf-8"))
    assert catalog["schema"] == "goodstretch.catalog.v1"
    assert catalog["safetyPolicy"]["medicalDevice"] is False
    assert len(catalog["quickRoutines"]) == 5 and len(catalog["moves"]) == 22
    for rel in ("lower-back-hip-unwind/index.html", "desk-shoulder-reset/index.html", "moves/index.html", "zh-hant/index.html"):
        page = (dist / rel).read_text("utf-8")
        assert 'rel="canonical"' in page and "<script>" not in page
        ld_blocks = re.findall(r'<script type="application/ld\+json">(.*?)</script>', page, re.S)
        assert ld_blocks, f"Missing JSON-LD in {rel}"
        for raw in ld_blocks:
            parsed = json.loads(raw)
            assert parsed.get("@context") == "https://schema.org"
    print(f"[PASS] Discovery pages, JSON-LD, sitemap.xml, robots.txt, llms.txt and catalog.json verified ({len(build_web.DISCOVERY_FILES)} files).")


class Verification(unittest.TestCase):
    test_audio = staticmethod(verify_audio)
    test_audio_mutations = staticmethod(verify_audio_mutations)
    test_security = staticmethod(verify_security)
    test_bright_media = staticmethod(verify_bright_media)
    test_assets = staticmethod(verify_icons)
    test_discovery = staticmethod(verify_discovery)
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
