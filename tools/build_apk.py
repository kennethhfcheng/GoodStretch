#!/usr/bin/env python3
"""Stage dist/ and verify the signature, size and contents of the Android APK."""

import argparse
import re
import base64
import zipfile
import glob
import hashlib
import os
import shutil
import subprocess
import sys
from pathlib import Path

if __package__:
    from .build_web import ROOT, DIST, web_bundle_files
else:
    from build_web import ROOT, DIST, web_bundle_files

ROOT_DIR = str(ROOT)
ANDROID_DIR = os.path.join(ROOT_DIR, "android")
ASSETS_DIR = os.path.join(ANDROID_DIR, "app", "src", "main", "assets")
RES_DIR = os.path.join(ANDROID_DIR, "app", "src", "main", "res")
OUT_DIR = os.path.join(ROOT_DIR, "outputs")


def find_gradle():
    if os.environ.get("GRADLE_BIN"):
        return os.environ["GRADLE_BIN"]
    dists = os.path.join(os.path.expanduser("~"), ".gradle", "wrapper", "dists")
    if os.path.isdir(dists):
        exe = "gradle.bat" if os.name == "nt" else "gradle"
        matches = sorted(glob.glob(os.path.join(dists, "*", "*", "*", "bin", exe)), reverse=True)
        if matches:
            return matches[0]
    return "gradle"


def find_apksigner():
    sdk = (
        os.environ.get("ANDROID_HOME")
        or os.environ.get("ANDROID_SDK_ROOT")
        or os.path.join(os.environ.get("LOCALAPPDATA", ""), "Android", "Sdk")
    )
    exe = "apksigner.bat" if os.name == "nt" else "apksigner"
    matches = sorted(glob.glob(os.path.join(sdk, "build-tools", "*", exe)), reverse=True)
    return matches[0] if matches else exe


def check_notices(root):
    bundled = (root / "dist/motion/LICENSES.txt").read_text("utf-8")
    for source in ("THIRD_PARTY_NOTICES.md", "LICENSE"):
        if (root / source).read_text("utf-8").strip() not in bundled:
            raise ValueError(f"Bundled notices differ from {source}")
    if "END OF TERMS AND CONDITIONS" not in bundled:
        raise ValueError("Missing Apache license")


def bundle_path(root, relative):
    path = root / "dist" / relative
    if path.resolve() != path or path.is_symlink():
        raise ValueError(f"Unsafe bundle path {relative}")
    if not path.is_file():
        raise FileNotFoundError(f"Run npm run build first. Missing {path}")
    return path


def stage_assets():
    check_notices(ROOT)
    dest = Path(ASSETS_DIR)
    if dest.resolve() != dest or dest.is_symlink():
        raise ValueError("Unsafe staging directory")
    files = web_bundle_files()
    folders = {Path(p).parent for p in files}
    dest.mkdir(parents=True, exist_ok=True)
    for old in dest.rglob("*"):
        relative = old.relative_to(dest)
        if old.is_symlink() or old.resolve() != old or (old.is_file() and old.stat().st_nlink > 1):
            raise ValueError(f"Unsafe staged file {old}")
        if old.is_dir() and relative in folders:
            continue
        if not old.is_file():
            raise ValueError(f"Unexpected staging entry {old}")
        if relative.as_posix() not in files:
            old.unlink()
    for path in files:
        target = dest / path
        target.parent.mkdir(exist_ok=True)
        shutil.copy2(bundle_path(ROOT, path), target)

    # Stage only the density-specific PNG fallbacks. Native adaptive icon XML
    # and vector resources are maintained in Android source control.
    for resource in ("mipmap-anydpi-v26/ic_launcher.xml", "mipmap-anydpi-v26/ic_launcher_round.xml",
                     "drawable/ic_launcher_foreground.xml"):
        if not os.path.isfile(os.path.join(RES_DIR, resource)):
            raise FileNotFoundError(f"Missing native launcher resource: {resource}")
    for folder, src_icon in (
        ("mipmap-hdpi", "icon-192.png"),
        ("mipmap-xhdpi", "icon-192.png"),
        ("mipmap-xxhdpi", "icon-192.png"),
        ("mipmap-xxxhdpi", "icon-512.png"),
    ):
        dst_dir = os.path.join(RES_DIR, folder)
        os.makedirs(dst_dir, exist_ok=True)
        shutil.copy2(DIST / "icons" / src_icon, os.path.join(dst_dir, "ic_launcher.png"))


def compute_bundle_manifest(root=None):
    root = Path(root or ROOT_DIR).resolve()
    check_notices(root)
    file_hashes = {}
    digest = hashlib.sha256()
    for rel in web_bundle_files(root):
        h = hashlib.sha256(bundle_path(root, rel).read_bytes()).hexdigest()
        file_hashes[rel] = h
        digest.update(f"{rel}\0{h}\n".encode("utf-8"))
    return digest.hexdigest()[:32], file_hashes


def has_release_signing():
    env_keys = (
        "GOODSTRETCH_KEYSTORE_PATH",
        "GOODSTRETCH_KEYSTORE_PASSWORD",
        "GOODSTRETCH_KEY_ALIAS",
        "GOODSTRETCH_KEY_PASSWORD",
    )
    if all(os.environ.get(k, "").strip() for k in env_keys):
        return True
    props = Path(ANDROID_DIR, "keystore.properties")
    if not props.is_file():
        return False
    values = {}
    for line in props.read_text("utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        values[k.strip()] = v.strip()
    return all(values.get(k) for k in ("storeFile", "storePassword", "keyAlias", "keyPassword"))


def verify_parity(apk):
    root = Path(ROOT_DIR)
    expected = web_bundle_files(root)
    with zipfile.ZipFile(apk) as archive:
        if archive.testzip() is not None:
            raise ValueError("Bad APK CRC")
        names = archive.namelist()
        if any("assets_src" in name.lower() or ".blend" in name.lower() for name in names):
            raise ValueError("Source data in APK")
        if sorted(n for n in names if n.startswith("assets/") and n not in ("assets/dexopt/baseline.prof", "assets/dexopt/baseline.profm")) != sorted("assets/" + p for p in expected):
            raise ValueError("APK asset inventory mismatch")
        for path in expected:
            if archive.read("assets/" + path) != bundle_path(root, path).read_bytes():
                raise ValueError("APK asset mismatch " + path)
    print(f"[PASS] {len(expected)} packaged assets match byte for byte")


def validate_repo(repo):
    if ".." in repo or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9_][A-Za-z0-9_.-]*", repo):
        raise ValueError("Invalid GitHub repository")
    return repo


def update_keys():
    public = os.environ.get("GOODSTRETCH_UPDATE_PUBLIC_KEY", "")
    private = os.environ.get("GOODSTRETCH_UPDATE_PRIVATE_KEY", "")
    if not public or not private:
        raise ValueError("Both GOODSTRETCH_UPDATE_PUBLIC_KEY and GOODSTRETCH_UPDATE_PRIVATE_KEY are required")
    der = base64.b64decode(public, validate=True)
    if len(der) != 91 or not der.startswith(base64.b64decode("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE")):
        raise ValueError("Expected a Base64 X.509 P-256 public key")
    # Keep the PEM out of command arguments while deriving the public key.
    derived = subprocess.run(["openssl", "pkey", "-passin", "pass:", "-pubout", "-outform", "DER"],
                             input=private.encode(), capture_output=True, check=True).stdout
    if derived != der:
        raise ValueError("Update signing key pair mismatch")
    return private.encode()


def verify_signature(built_apk, require_release_signing, require_v2=False):
    signer = find_apksigner()
    print(f"Verifying APK signature with: {signer}")
    v = subprocess.run([signer, "verify", "--verbose", "--print-certs", built_apk], capture_output=True, text=True)
    if v.returncode != 0:
        print(v.stdout)
        print(v.stderr, file=sys.stderr)
        raise RuntimeError("apksigner verify failed")
    if require_release_signing and (
            "Signer #1 certificate DN:" not in v.stdout or re.search(r"CN\s*=\s*Android Debug", v.stdout, re.I)):
        raise RuntimeError("Refusing to ship a debug-signed APK under --require-release-signing")

    if (require_release_signing or require_v2) and "Verified using v2 scheme (APK Signature Scheme v2): true" not in v.stdout:
        raise ValueError("Missing v2 signature")
    if require_release_signing:
        public = os.environ.get("GOODSTRETCH_UPDATE_PUBLIC_KEY", "").encode()
        with zipfile.ZipFile(built_apk) as archive:
            if not public or not any(public in archive.read(n) for n in archive.namelist()
                                     if re.fullmatch(r"classes[0-9]*\.dex", n)):
                raise ValueError("APK does not contain the configured update verification key")


def build_apk(require_release_signing=False, github_repo=None):
    if github_repo is not None:
        validate_repo(github_repo)
    if require_release_signing:
        update_keys()
    release_signed = has_release_signing()
    if require_release_signing and not release_signed:
        raise SystemExit(
            "Release signing keystore not configured. Set GOODSTRETCH_KEYSTORE_* env vars or android/keystore.properties."
        )
    if not release_signed:
        print("WARNING: Release keystore not configured; signing with local debug keystore (not suitable for public GitHub Releases).")
    stage_assets()
    bundle_hash, _ = compute_bundle_manifest(ROOT_DIR)
    gradle = find_gradle()
    print(f"Using Gradle: {gradle} (bundleHash={bundle_hash})")
    env = os.environ.copy()
    env.pop("GOODSTRETCH_UPDATE_PRIVATE_KEY", None)
    if not env.get("ANDROID_HOME") and not env.get("ANDROID_SDK_ROOT"):
        default_sdk = os.path.join(env.get("LOCALAPPDATA", ""), "Android", "Sdk")
        if os.path.isdir(default_sdk):
            env["ANDROID_HOME"] = default_sdk
    cmd = [gradle, ":app:assembleRelease", "--no-daemon", f"-PbundledWebHash={bundle_hash}"]
    if github_repo:
        cmd.append(f"-PgoodstretchGithubRepo={github_repo}")
    res = subprocess.run(cmd, cwd=ANDROID_DIR, env=env)
    if res.returncode != 0:
        sys.exit(res.returncode)

    apk_glob = glob.glob(os.path.join(ANDROID_DIR, "app", "build", "outputs", "apk", "release", "*.apk"))
    if not apk_glob:
        raise FileNotFoundError("No release APK produced by Gradle.")
    built_apk = apk_glob[0]

    verify_signature(built_apk, require_release_signing, require_v2=True)
    dual = any(p.startswith("motion/female/") for p in web_bundle_files())
    warn, cap = (24_000_000, 24_800_000) if dual else (10_500_000, 12_000_000)
    size = os.path.getsize(built_apk)
    if size > warn:
        print(f"WARNING: exceeds the {warn / 1e6:g} MB target")
    if size > cap or (dual and size == cap):
        raise ValueError(f"Signed APK exceeds the {cap / 1e6:g} MB distribution cap")
    verify_parity(built_apk)
    os.makedirs(OUT_DIR, exist_ok=True)
    out_apk = os.path.join(OUT_DIR, "GoodStretch.apk")
    if os.path.lexists(out_apk) and (os.path.islink(out_apk) or os.stat(out_apk).st_nlink > 1):
        raise ValueError("Linked APK output")
    shutil.copy2(built_apk, out_apk)
    sha256 = hashlib.sha256(open(out_apk, "rb").read()).hexdigest()
    sz_kb = os.path.getsize(out_apk) / 1024
    print(f"[PASS] Signed APK ready: {out_apk} ({sz_kb:.1f} KB, sha256={sha256[:16]}...)")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--require-release-signing", action="store_true", help="Fail if release keystore is not configured")
    parser.add_argument("--github-repo", default=None, help="Override GitHub owner/repo baked into BuildConfig")
    build_apk(**vars(parser.parse_args()))
