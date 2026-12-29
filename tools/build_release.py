#!/usr/bin/env python3
"""Packages GitHub Release artifacts for GoodStretch's hybrid OTA + APK updater.

Produces inside outputs/release/ (or --out-dir):
  - goodstretch-ota.zip     Deterministic zip of all web/art/motion assets
  - GoodStretch.apk         Copied signed APK (if available)
  - update-manifest.json   SHA-256 manifest (detached DER .sig when configured)
  - SHA256SUMS.txt         Checksums for all published release files
"""

import argparse
import subprocess
import tempfile
import datetime as dt
import hashlib
import json
import os
import re
import shutil
import zipfile
from pathlib import Path

if __package__:
    from .build_apk import compute_bundle_manifest, web_bundle_files, bundle_path, validate_repo, update_keys, verify_signature, verify_parity
else:
    from build_apk import compute_bundle_manifest, web_bundle_files, bundle_path, validate_repo, update_keys, verify_signature, verify_parity

ROOT_DIR = Path(__file__).resolve().parents[1]
GRADLE_FILE = ROOT_DIR / "android" / "app" / "build.gradle.kts"
DATA_FILE = ROOT_DIR / "web/data/exercises.json"
DEFAULT_APK = ROOT_DIR / "outputs" / "GoodStretch.apk"
DEFAULT_OUT = ROOT_DIR / "outputs" / "release"
FIXED_ZIP_DATE = (2026, 1, 1, 0, 0, 0)


def read_gradle_versions():
    text = GRADLE_FILE.read_text("utf-8")
    code_match = re.search(r"versionCode\s*=\s*(\d+)", text)
    name_match = re.search(r'versionName\s*=\s*"([^"]+)"', text)
    if not code_match or not name_match:
        raise ValueError(f"Could not parse versionCode/versionName from {GRADLE_FILE}")
    return int(code_match.group(1)), name_match.group(1)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def build_ota_zip(root, dest_zip):
    files = web_bundle_files(root)
    with zipfile.ZipFile(dest_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel in files:
            info = zipfile.ZipInfo(rel, date_time=FIXED_ZIP_DATE)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            zf.writestr(info, bundle_path(root, rel).read_bytes())
    return files


def build_release(
    repo=None,
    tag=None,
    min_native_version_code=None,
    notes="",
    apk_path=None,
    out_dir=None,
    require_apk=False,
    require_release_signing=False,
):
    data = json.loads(DATA_FILE.read_text("utf-8"))
    app_version = data["appVersion"]
    version_code, gradle_version = read_gradle_versions()
    if gradle_version != app_version:
        raise ValueError(
            f"Version mismatch: web/data/exercises.json appVersion={app_version} != android/app/build.gradle.kts versionName={gradle_version}"
        )

    repo = validate_repo(repo if repo is not None else data.get("updateRepo", "kennethhfcheng/GoodStretch"))
    tag = tag if tag is not None else f"v{app_version}"
    if not re.fullmatch(r"v[0-9]+\.[0-9]+\.[0-9]+", tag) or tag != f"v{app_version}":
        raise ValueError("Expected v<appVersion> release tag")
    src_apk = Path(apk_path or DEFAULT_APK)
    if (require_apk or require_release_signing) and not src_apk.is_file():
        raise FileNotFoundError(f"Required APK missing: {src_apk}")
    if require_release_signing:
        verify_signature(src_apk, True)
        verify_parity(src_apk)
    signing_key = update_keys() if require_release_signing or os.getenv("GOODSTRETCH_UPDATE_PRIVATE_KEY") else None
    min_native = (
        int(min_native_version_code)
        if min_native_version_code is not None
        else int(data.get("minNativeVersionCode", version_code))
    )
    if not 1 <= min_native <= version_code:
        raise ValueError(f"minNativeVersionCode ({min_native}) must be between 1 and versionCode ({version_code})")

    out_path = Path(out_dir or DEFAULT_OUT)
    out_path.mkdir(parents=True, exist_ok=True)

    bundle_hash, file_hashes = compute_bundle_manifest(ROOT_DIR)
    ota_zip = out_path / "goodstretch-ota.zip"
    build_ota_zip(ROOT_DIR, ota_zip)
    ota_sha = sha256_file(ota_zip)
    ota_size = ota_zip.stat().st_size

    base_download = f"https://github.com/{repo}/releases/download/{tag}"
    manifest = {
        "schema": "goodstretch.update.v1",
        "version": app_version,
        "versionCode": version_code,
        "minNativeVersionCode": min_native,
        "bundleHash": bundle_hash,
        "publishedAt": dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "notes": notes.strip(),
        "ota": {
            "url": f"{base_download}/goodstretch-ota.zip",
            "sha256": ota_sha,
            "sizeBytes": ota_size,
            "files": file_hashes,
        },
    }

    sums = [(ota_sha, ota_zip.name)]
    if src_apk.is_file():
        dst_apk = out_path / "GoodStretch.apk"
        if src_apk.resolve() != dst_apk.resolve():
            shutil.copy2(src_apk, dst_apk)
        apk_sha = sha256_file(dst_apk)
        manifest["apk"] = {
            "url": f"{base_download}/GoodStretch.apk",
            "sha256": apk_sha,
            "sizeBytes": dst_apk.stat().st_size,
        }
        sums.append((apk_sha, dst_apk.name))
    else:
        (out_path / "GoodStretch.apk").unlink(missing_ok=True)

    manifest_path = out_path / "update-manifest.json"
    manifest_bytes = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    if len(manifest_bytes) > 256 * 1024:
        raise ValueError("Manifest exceeds Android updater size limit")
    sig_path = out_path / "update-manifest.json.sig"
    sig_path.unlink(missing_ok=True)
    manifest_path.write_bytes(manifest_bytes)
    if signing_key:
        with tempfile.TemporaryDirectory(prefix="goodstretch-sign-") as directory:
            with tempfile.NamedTemporaryFile(dir=directory, delete=False) as key:
                key.write(signing_key)
            signature = subprocess.run(["openssl", "dgst", "-sha256", "-sign", key.name, str(manifest_path)],
                                       capture_output=True, check=True).stdout
        sig_path.write_bytes(signature)
        sums.append((sha256_file(sig_path), sig_path.name))
    else:
        print("WARNING: Unsigned development manifest. In-app updates disabled.")
    sums.append((sha256_file(manifest_path), manifest_path.name))

    sums_path = out_path / "SHA256SUMS.txt"
    sums_text = "".join(f"{digest}  {name}\n" for digest, name in sorted(sums, key=lambda x: x[1]))
    sums_path.write_text(sums_text, encoding="utf-8")

    print(
        f"[PASS] Release {tag} staged in {out_path} "
        f"(bundleHash={bundle_hash}, ota={ota_size / 1024:.1f} KB, apk={'yes' if 'apk' in manifest else 'no'})"
    )
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", "--github-repo", default=None, help="GitHub owner/repo (default from web/data/exercises.json)")
    parser.add_argument("--tag", default=None, help="Release git tag (default v<appVersion>)")
    parser.add_argument("--min-native-version-code", type=int, default=None, help="Minimum APK versionCode required for OTA")
    parser.add_argument("--notes", default="", help="Short release notes included in update-manifest.json")
    parser.add_argument("--notes-file", default=None, help="Read release notes from a text/markdown file")
    parser.add_argument("--apk", default=None, help="Path to signed APK (default outputs/GoodStretch.apk)")
    parser.add_argument("--out-dir", default=None, help="Output directory (default outputs/release)")
    parser.add_argument("--require-apk", action="store_true", help="Fail if APK is missing")
    parser.add_argument("--require-release-signing", action="store_true", help="Require release APK and signed OTA manifest")
    args = parser.parse_args()
    notes = Path(args.notes_file).read_text("utf-8") if args.notes_file else args.notes
    build_release(
        repo=args.repo,
        tag=args.tag,
        min_native_version_code=args.min_native_version_code,
        notes=notes,
        apk_path=args.apk,
        out_dir=args.out_dir,
        require_apk=args.require_apk,
        require_release_signing=args.require_release_signing,
    )


if __name__ == "__main__":
    main()
