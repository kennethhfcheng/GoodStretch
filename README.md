# GoodStretch

**GoodStretch** — *A local-first, ad-free, open-source stretching, mobility, and lifting tracker for desk workers and lifters.*

- **Five Quick Routines** draw from a library of 22 moves with 3D demonstrations and offline illustrations. Start with **Morning Full-Body**, take a desk break with **Desk & Shoulder Reset**, or finish the day with **Lower-Back & Hip Unwind**.
- **Daily Mobility** follows a 30-day progression with a gentle option. A quick routine or Desk Reset leaves your place in the program intact.
- **Lifting Log** tracks sets, warmups, rest timers and personal records. After training, Today suggests **Post-Leg Day Unload** or **Post-Upper Body Open**. Import and export FitNotes CSV, or import a FitNotes backup on Android.
- **Optional Sport Packs** add Ski Prep or Racket Sports recovery. Both start off for new users. Turn them on in **Settings**.
- **On-device privacy** keeps 100% of your training and check-in history on your device unless you export it. No account, ads or analytics. Android supports signed updates from GitHub Releases on request.

At first launch, acknowledge the safety notice to enable guidance or choose **Use tracking only** to log workouts, measurements and check-ins. Change modes in **Settings → Exercise mode**.

## Run locally

1. Follow [Build and verify](#build-and-verify), then open `dist/index.html` in a modern browser with the rest of `dist/` beside it, or install a signed Android APK from a trusted release. For an installable web app, serve the generated web assets from a dedicated HTTPS origin (such as GitHub Pages via [the Pages workflow](.github/workflows/pages.yml)) or localhost.
2. **iPhone & iPad (iOS PWA):** Open the hosted HTTPS URL in Safari, tap **Share → Add to Home Screen**, then launch **GoodStretch** from your Home Screen. Installing to the Home Screen enables full-screen mode, offline 3D motion clips, and persistent local storage (regular Safari tabs may clear site data after 7 days of inactivity).
3. Use **Lift** for sets, warmups, timers and body metrics. **Progress** shows activity, streaks, check-ins, records and charts. Guided mode adds **Today** and the **Moves** library. High symptom ratings pause guided exercise. See [Health and safety](HEALTH_AND_SAFETY.md).
4. The Android package and local folder include offline media. The hosted web app caches its shell and illustrations, then caches motion clips (with iOS Safari byte-range playback support) as you use them. **Video** opens an external YouTube reference. **Settings → Updates** checks GitHub Releases on request.

## Data and backups

Records stay on the device in IndexedDB with a limited local storage fallback. Storage is separate for each app, browser profile and origin. GoodStretch installs as a separate Android app (`app.goodstretch`). Before switching, export a JSON backup from your previous installation. GoodStretch can restore earlier v3 backups. Verify your records before clearing the previous installation. See [Privacy](PRIVACY.md).

- **Settings → Data & Backups** imports a FitNotes CSV or, on Android, a `.fitnotes` backup. Android also accepts shared CSV text. Review the preview before importing. CSV notes longer than 2,000 characters are shortened.
- FitNotes CSV export uses eight columns by default. Select **Include warmups & notes** for a Comment column and **Include mobility sessions** to export session rows.
- **JSON backup** exports local history and preferences in the `goodstretch.backup.v3` format, including private check-ins. **Restore JSON** replaces history and preferences after confirmation, discards obsolete settings and resets running timers. The current device’s exercise mode stays in effect. Store exported files privately.

## Build and verify

Use Python 3.12 and Node.js 22 or later. From the repository root, install the dependencies and generate the app before running tests.

```sh
npm ci
python -m pip install pillow==12.2.0
npm run build
npm test
npm run verify
```

Open `dist/index.html` directly, or run `python -m http.server 8000 --directory dist --bind 127.0.0.1` and visit [localhost](http://127.0.0.1:8000/) for service worker support. Publish only `dist/`. Rebuild after editing [web](web/), [assets](assets/) or [motion metadata](data/motion/).

With Chrome installed, run `npm run test:e2e` for Lift and `npm run test:motion` for both figures, local playback and the offline PWA. The tests use Playwright Chromium when installed. Set `CHROME_CHANNEL=chrome` to select Chrome for H.264 support. OpenSSL enables the signed-manifest round trip in verification.

For a sideload build, install JDK 17, Android SDK 35 with build tools 35.0.0, and Gradle 8.11.1. Run `python tools/build_apk.py` after the web build. It stages the same files as the OTA package, checks the APK signature and asset contents, then writes `outputs/GoodStretch.apk`. Without a release keystore this is a local debug-signed build. See [Architecture](docs/ARCHITECTURE.md) and [Contributing](CONTRIBUTING.md).

## GitHub Releases & In-App Updates

GoodStretch supports hybrid in-app updates from GitHub Releases (**Settings → Updates → Check for updates**):

- **Web / art / motion changes (OTA):** Bump `appVersion` in [web/data/exercises.json](web/data/exercises.json) and `versionCode`/`versionName` in [android/app/build.gradle.kts](android/app/build.gradle.kts) while keeping `minNativeVersionCode` unchanged. Installed APKs verify the manifest signature, SHA-256 file inventory and bundle hash, apply `goodstretch-ota.zip` in-app, and reload without an Android installer prompt (with automatic rollback if a bundle fails to boot twice).
- **Native Kotlin changes (APK):** Bump `minNativeVersionCode` in [web/data/exercises.json](web/data/exercises.json) to the new `versionCode`. Installed APKs download `GoodStretch.apk`, verify its hash, package name, version and signing certificate, then request confirmation through Android PackageInstaller.

### Release signing & automated publish

1. Generate a persistent release keystore once (keep it outside git):
   ```powershell
   keytool -genkeypair -v -keystore goodstretch-release.jks -alias goodstretch -keyalg RSA -keysize 2048 -validity 10000
   ```
2. For local signed builds, create `android/keystore.properties` (gitignored) with `storeFile`, `storePassword`, `keyAlias`, and `keyPassword`.
3. Generate a separate ECDSA P-256 update key outside the repository. With OpenSSL, run `openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out update.pem`, then `openssl pkey -in update.pem -pubout -outform DER -out update.der` and `openssl base64 -A -in update.der`. Keep the private PEM and keystore securely backed up.
4. Configure `GOODSTRETCH_UPDATE_PRIVATE_KEY` with the complete PEM and `GOODSTRETCH_UPDATE_PUBLIC_KEY` with the single-line Base64 public DER. Add both as GitHub Actions secrets alongside `GOODSTRETCH_KEYSTORE_BASE64`, `GOODSTRETCH_KEYSTORE_PASSWORD`, `GOODSTRETCH_KEY_ALIAS` and `GOODSTRETCH_KEY_PASSWORD`. Only the public key goes into the app. An empty public key disables Android updates. Local debug builds and unsigned manifests are for development only.
5. For a local production check, run `python tools/build_apk.py --require-release-signing` and `python tools/build_release.py --require-release-signing`. The [release workflow](.github/workflows/release.yml) accepts a matching version tag or a manual run on main. It publishes the APK, OTA ZIP, manifest, detached DER signature (`update-manifest.json.sig`) and SHA256SUMS.txt. Every update needs a higher version code.

## Licensing and policies

The [split license](LICENSE) covers original software and documentation under MIT, motion clips and stills under CC BY-SA 4.0, and the 23 separate exercise illustrations under CC0 1.0 Universal. See [third-party notices](THIRD_PARTY_NOTICES.md) and [bundled credits](assets/motion/LICENSES.txt) for sources, modifications and Android library terms.

Read [Terms](TERMS.md), [Privacy](PRIVACY.md), [Health and safety](HEALTH_AND_SAFETY.md) and [Security](SECURITY.md). The [exercise programming notes](research/youtube-fitness-research.md) list external demonstrations.
