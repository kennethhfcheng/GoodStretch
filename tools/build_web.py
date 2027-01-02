"""Build the self-contained GoodStretch web app in dist/ with Python and esbuild."""
import hashlib
import base64
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

if __package__:
    from . import build_discovery, motion_assets
else:
    import build_discovery
    import motion_assets

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
SRC = WEB / "src"
DIST = ROOT / "dist"
ICONS = ("icons/logo.svg", "icons/icon-192.png", "icons/icon-512.png")
WEB_ASSETS = ("icons/social-preview.png",)
DISCOVERY_FILES = build_discovery.DISCOVERY_FILES
TEXT_ASSETS = frozenset({"icons/logo.svg", "manifest.json", "audio/manifest.json"})
EXERCISES = tuple(json.loads((WEB / "data/exercises.json").read_text("utf8"))["exercises"])
AUDIO = ("audio/manifest.json", "audio/zen-loop.mp3", *(
    filename for voice in ("en-f", "en-m", "yue-f", "yue-m")
    for filename in (f"audio/shared-{voice}.mp3", *(f"audio/ex-{voice}-{code}.mp3" for code in EXERCISES))
))

LOCALE_NAME = r"[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\.json"


def locale_paths(root):
    folder = Path(root).resolve() / "web/data/locales"
    if not folder.is_dir() or folder.resolve() != folder:
        return []
    return sorted(
        f"locales/{path.stem}.js"
        for path in folder.glob("*.json")
        if re.fullmatch(LOCALE_NAME, path.name) and path.is_file() and not path.is_symlink()
    )


def inline_json(value):
    raw = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return raw.replace("<", "\\u003c").replace(">", "\\u003e").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def compile_locales(target):
    paths = locale_paths(ROOT)
    (target / "locales").mkdir()
    for name in paths:
        code = Path(name).stem
        raw = inline_json(json.loads((WEB / "data/locales" / f"{code}.json").read_text("utf8")))
        js = f"window.GOODSTRETCH_LOCALES=window.GOODSTRETCH_LOCALES||{{}};window.GOODSTRETCH_LOCALES[{json.dumps(code)}]={raw};\n"
        check_bundle(js)
        (target / name).write_bytes(js.encode("utf8"))
    return paths


def compile_notices(target):
    # Ship executable data beside the locale scripts so file: never needs fetch.
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text("utf8").strip()
    license_text = (ROOT / "LICENSE").read_text("utf8").strip()
    bundled = (target / "motion/LICENSES.txt").read_text("utf8")
    if not bundled.startswith(notices + "\n\n" + license_text):
        raise ValueError("Refresh the bundled notices and license")
    sources = []
    for block in notices.split("\n## ")[1:]:
        heading, body = block.strip().split("\n", 1)
        paragraphs = []
        for paragraph in body.strip().split("\n\n"):
            label, *links = paragraph.splitlines()
            if any(not link.startswith("https://") for link in links):
                raise ValueError(f"Invalid source URL in {heading}")
            paragraphs.append([label, links])
        sources.append([heading, paragraphs])
    remainder = bundled.split(license_text, 1)[1].lstrip("\n")
    apache, *cc = re.split(r"^--- (CC[^\n]+) ---\n", remainder, flags=re.M)
    licenses = {"MIT": license_text.split("Creative Commons Attribution-ShareAlike")[0].split("MIT License\n-----------\n")[1].strip(),
                "Apache 2.0": apache.rstrip(), **dict(zip(cc[::2], cc[1::2], strict=True))}
    if len(licenses) != 5 or "END OF TERMS AND CONDITIONS" not in apache:
        raise ValueError("Incomplete legal texts")
    script = "window.GOODSTRETCH_NOTICES=" + inline_json(dict(sources=sources, licenses=licenses)) + ";"
    check_bundle(script)
    (target / "notices.js").write_bytes(script.encode("utf8"))


def esbuild(entry, *, source=None):
    """Bundle from the repository root, returning the one inline output and its input graph."""
    build = """
        const entry = process.argv[1];
        const options = {
            bundle: true, minify: true, charset: "utf8", target: ["chrome100", "safari15"],
            write: false, metafile: true,
        };
        if (entry) options.entryPoints = [entry];
        else options.stdin = {contents: require("node:fs").readFileSync(0, "utf8"), loader: "js"};
        if (!entry.endsWith(".css")) options.format = "iife";
        const {outputFiles, metafile} = require("esbuild").buildSync(options);
        if (outputFiles.length !== 1) throw Error("Expected one inline bundle");
        process.stdout.write(JSON.stringify([outputFiles[0].text.trim(), metafile.inputs]));
    """
    result = subprocess.run(["node", "-e", build, entry], cwd=ROOT, input=(source or "").encode(),
                            stdout=subprocess.PIPE, check=True)
    return json.loads(result.stdout)


def bundle_scripts():
    script, inputs = esbuild("web/src/app.js")
    if any(path.endswith(".json") for path in inputs):
        raise ValueError("App data must be embedded once by the HTML template")
    return script, inputs


def content_policy(html):
    hashes = " ".join("'sha256-" + base64.b64encode(hashlib.sha256(script.encode()).digest()).decode() + "'"
                      for script in re.findall(r"<script>(.*?)</script>", html, re.S))
    return ("default-src 'self'; base-uri 'none'; object-src 'none'; form-action 'none'; "
            "script-src 'self' " + hashes + "; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data: blob:; media-src 'self' blob:; frame-src https://www.youtube-nocookie.com; "
            "connect-src 'self' https://api.github.com; worker-src 'self'")


def check_bundle(*parts):
    if any(re.search(r"</(?:script|style)", part, re.I) for part in parts):
        raise ValueError("Closing tag in bundled code")


def web_bundle_files(root=ROOT):
    """Files shared by the APK and OTA. Only the browser distribution includes sw.js."""
    return sorted(["index.html", "styles.css", "manifest.json", *ICONS, "notices.js",
                   *AUDIO, *locale_paths(root), *motion_assets.paths(root)])


def render(target):
    media, version = motion_assets.generate(ROOT, target)
    data = json.loads((WEB / "data/exercises.json").read_text("utf8"))
    data["coaching"] = json.loads((WEB / "data/coaching.json").read_text("utf8"))
    motion_assets.assign_variants(ROOT, data)
    compile_notices(target)
    for path in [*ICONS, *WEB_ASSETS, *AUDIO, "manifest.json"]:
        source = (WEB if path == "manifest.json" else ROOT / "assets") / path
        if source.resolve() != source or source.is_symlink():
            raise ValueError(f"Unsafe asset {path}")
        (target / path).parent.mkdir(exist_ok=True)
        if path in TEXT_ASSETS:
            (target / path).write_bytes(source.read_text("utf8").replace("\r\n", "\n").replace("\r", "\n").encode("utf8"))
        else:
            shutil.copyfile(source, target / path)

    locales = compile_locales(target)
    scripts, _ = bundle_scripts()
    styles, _ = esbuild("web/styles.css")
    check_bundle(scripts, styles, (target / "motion/player.js").read_text("utf8"))
    site_url = build_discovery.site_url()
    zh_locale = json.loads((WEB / "data/locales/zh-Hant.json").read_text("utf8"))
    build_discovery.render_discovery(target, data, zh_locale, site_url)
    og_image = f"{site_url}/icons/social-preview.png"
    og_url_tag = f'<meta property="og:url" content="{site_url}/">\n'
    canonical_url = f"{site_url}/"
    zh_url = f"{site_url}/zh-hant/"
    ld_json = build_discovery.json_ld_text(build_discovery.software_json_ld(site_url, data))
    (target / "styles.css").write_bytes(styles.encode("utf8"))
    # A previous worker denies newly introduced paths, but passes through
    # versioned requests. The current worker precaches this exact URL.
    style_url = "styles.css?v=" + hashlib.sha256(styles.encode("utf8")).hexdigest()[:12]
    html = (WEB / "index.template.html").read_text("utf8").format(
        scripts=scripts, style_url=style_url, data_json=inline_json(data), policy="{policy}",
        locale_tags="\n".join(f'<script src="{path}"></script>' for path in locales),
        logo=(target / "icons/logo.svg").read_text("utf8"),
        og_image=og_image, og_url_tag=og_url_tag, canonical_url=canonical_url,
        zh_url=zh_url, ld_json=ld_json)
    html = html.replace("{policy}", content_policy(html), 1).encode("utf8")
    if len(html) >= 300_000:
        raise ValueError(f"HTML budget exceeded ({len(html):,} bytes)")
    if len(html) > 295_000:
        print("WARNING: Under 5 KB reserve.")
    (target / "index.html").write_bytes(html)

    template = (WEB / "sw.template.js").read_text("utf8")
    digest = hashlib.sha256(template.encode() + version.encode())
    for path in ["index.html", "styles.css", "manifest.json", "motion/player.js", "motion/LICENSES.txt", *ICONS, "notices.js", *locales, AUDIO[0]]:
        digest.update((target / path).read_bytes())
    audio_digest = hashlib.sha256()
    for path in AUDIO[1:]:
        audio_digest.update(hashlib.sha256((target / path).read_bytes()).digest())
    values = dict(CACHE_NAME="goodstretch-v" + data["appVersion"], SHELL_HASH=digest.hexdigest()[:12],
                  STYLE_URL=style_url, LOCALE_ASSETS=locales, MOTION_ASSETS=media, AUDIO_ASSETS=AUDIO[1:],
                  DISCOVERY_PATHS=build_discovery.discovery_sw_paths(),
                  AUDIO_CACHE="goodstretch-audio-v" + audio_digest.hexdigest()[:16],
                  MOTION_CACHE="goodstretch-motion-v" + version)
    worker = re.sub(r"{{(\w+)}}", lambda m: json.dumps(values[m[1]]), template)
    (target / "sw.js").write_bytes(worker.encode("utf8"))


def build():
    if DIST.is_symlink() or DIST.resolve() != DIST:
        raise ValueError("Unsafe dist directory")
    # Render in a fresh directory. Failed renders leave the last successful build intact.
    with tempfile.TemporaryDirectory(dir=ROOT, prefix=".web-") as temp:
        target = Path(temp) / "dist"
        render(target)
        if DIST.exists():
            shutil.rmtree(DIST)
        target.rename(DIST)
    print(f"Built dist/index.html ({(DIST / 'index.html').stat().st_size:,} bytes)")


if __name__ == "__main__":
    build()
