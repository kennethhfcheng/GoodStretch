"""Build the self-contained GoodStretch web app in dist/ with Python and esbuild."""
import hashlib
import base64
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

if __package__:
    from . import motion_assets
else:
    import motion_assets

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
SRC = WEB / "src"
DIST = ROOT / "dist"
ICONS = ("icons/logo.svg", "icons/icon-192.png", "icons/icon-512.png")

ART_NAME = r"(E11-(?:heel-tap|full-reach)|E(?:0[1-9]|1[0-2])|S0[1-6]|U0[1-4])-(start|hold)\.(webp)"
LOCALE_NAME = r"[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*\.json"
GLOW = {"E06": [[209, 166, 14, 32, "accent"], [194, 144, 10, 15, "teal"]]}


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


def art_inventory(root):
    art = {}
    folder = root.resolve() / "art"
    if folder.resolve() != folder:
        return art
    for path in sorted(folder.glob("*")):
        match = re.fullmatch(ART_NAME, path.name)
        if match and path.is_file() and not path.is_symlink():
            key, pose, _ = match.groups()
            spec = art.setdefault(key, {})
            if pose in spec:
                raise ValueError(f"Duplicate artwork for {key}-{pose}")
            spec[pose] = f"art/{path.name}"
            if key in motion_assets.FIGURE_SIDES["male"][2]:
                spec["workingSide"] = motion_assets.FIGURE_SIDES["male"][2][key]
            if key in GLOW:
                spec["glow"] = GLOW[key]
    return art


def art_paths(art):
    return sorted(path for spec in art.values() for pose, path in spec.items() if pose in ("hold", "start"))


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
    return sorted(["index.html", "manifest.json", *ICONS, *art_paths(art_inventory(root / "assets")),
                   *locale_paths(root), *motion_assets.paths(root)])


def render(target):
    media, version = motion_assets.generate(ROOT, target)
    data = json.loads((WEB / "data/exercises.json").read_text("utf8"))
    motion_assets.assign_variants(ROOT, data)
    data["art"] = art_inventory(ROOT / "assets")
    if data["art"].keys() != motion_assets.SCHEDULE.keys():
        raise ValueError("Incomplete illustration inventory")
    assets = art_paths(data["art"])
    for path in [*ICONS, *assets, "manifest.json"]:
        source = (WEB if path == "manifest.json" else ROOT / "assets") / path
        if source.resolve() != source or source.is_symlink():
            raise ValueError(f"Unsafe asset {path}")
        (target / path).parent.mkdir(exist_ok=True)
        shutil.copyfile(source, target / path)

    locales = compile_locales(target)
    scripts, _ = bundle_scripts()
    styles, _ = esbuild("web/styles.css")
    check_bundle(scripts, styles, (target / "motion/player.js").read_text("utf8"))
    html = (WEB / "index.template.html").read_text("utf8").format(
        styles=styles, scripts=scripts, data_json=inline_json(data), policy="{policy}",
        locale_tags="\n".join(f'<script src="{path}"></script>' for path in locales),
        logo=(target / "icons/logo.svg").read_text("utf8"))
    html = html.replace("{policy}", content_policy(html), 1).encode("utf8")
    if len(html) >= 300_000:
        raise ValueError(f"HTML budget exceeded ({len(html):,} bytes)")
    if len(html) > 295_000:
        print("WARNING: Under 5 KB reserve.")
    (target / "index.html").write_bytes(html)

    template = (WEB / "sw.template.js").read_text("utf8")
    digest = hashlib.sha256(template.encode() + version.encode())
    for path in ["index.html", "manifest.json", "motion/player.js", "motion/LICENSES.txt", *ICONS, *assets, *locales]:
        digest.update((target / path).read_bytes())
    values = dict(CACHE_NAME="goodstretch-v" + data["appVersion"], SHELL_HASH=digest.hexdigest()[:12],
                  ART_ASSETS=assets, LOCALE_ASSETS=locales, MOTION_ASSETS=media,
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
