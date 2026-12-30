<p align="center">
  <img src="assets/icons/icon-512.png" alt="GoodStretch icon" width="84" height="84">
</p>

<h1 align="center">GoodStretch</h1>

<p align="center">
  <strong>Local-first, ad-free, open-source stretching, mobility, and lifting tracker for desk workers and lifters.</strong><br>
  Offline 3D demos · Hands-free Auto mode · EN / 繁體中文 · Zero accounts, zero ads, 100% on-device privacy.
</p>

<p align="center">
  <img src="docs/images/github-social-preview.png" alt="GoodStretch preview" width="820">
</p>

## Try GoodStretch

> **Live Web App (iPhone, Android & Desktop):** **[https://kennethhfcheng.github.io/GoodStretch/](https://kennethhfcheng.github.io/GoodStretch/)**

- **iPhone & iPad (iOS):** Open the link in **Safari** (if opening from Instagram or another app, tap **`⋯` → Open in Safari** first), then tap **Share → Add to Home Screen** for full-screen mode, offline 3D clips, and persistent local storage.
- **Android:** Open in **Chrome** and tap **Install app / Add to Home Screen**, or sideload the signed `GoodStretch.apk` from GitHub Releases for bundled offline media and in-app OTA updates.

## Screenshots

| Today · 3D Guided (Bright) | Auto · Hands-Free (Dim) | Lift · Sets, Plates & PRs | Progress · Streaks & Check-In |
| :---: | :---: | :---: | :---: |
| <img src="docs/images/today-bright.png" alt="Today screen with 3D exercise demo" width="210"> | <img src="docs/images/auto-dim.png" alt="Hands-free Auto mode with breathing timer" width="210"> | <img src="docs/images/lift-bright.png" alt="Lift log with plate solver and PR badges" width="210"> | <img src="docs/images/progress-dim.png" alt="Progress streaks and 0-5 stiffness check-in" width="210"> |

## Highlights

- **Five Quick Routines** draw from a library of 22 moves with Male & Female 3D demonstrations and offline posters. Start with **Morning Full-Body**, take a desk break with **Desk & Shoulder Reset**, or finish the day with **Lower-Back & Hip Unwind**.
- **Daily Mobility** follows a 30-day progression with a gentle option. A quick routine or Desk Reset leaves your place in the program intact.
- **Hands-Free Auto Mode** guides you end-to-end with an expanding inhale/exhale circular timer, 15-second posture previews, audio cues, haptics, and screen wake lock.
- **Lifting Log** tracks sets, warmups, barbell plate loading, rest timers, and personal records. After training, Today suggests **Post-Leg Day Unload** or **Post-Upper Body Open**.
- **Optional Sport Packs** add Ski Prep or Racket Sports recovery. Both start off for new users. Turn them on in **Settings**.
- **Bilingual (EN / 繁體中文)** with an inline language toggle on first launch and in **Settings**.
- **On-device privacy** keeps 100% of your training and check-in history on your device unless you share a workout summary. No account, ads, or analytics. Android supports signed updates from GitHub Releases on request.

At first launch, acknowledge the safety notice to enable guidance or choose **Use tracking only** to log workouts, measurements and check-ins. Change modes in **Settings → Exercise mode**.

## Run locally

1. Follow [Build and verify](#build-and-verify), then open `dist/index.html` in a modern browser with the rest of `dist/` beside it, or install a signed Android APK from a trusted release. For an installable web app, serve the generated web assets from a dedicated HTTPS origin (such as GitHub Pages via [the Pages workflow](.github/workflows/pages.yml)) or localhost.
2. **iPhone & iPad (iOS PWA):** Open the hosted HTTPS URL in Safari, tap **Share → Add to Home Screen**, then launch **GoodStretch** from your Home Screen. Installing to the Home Screen enables full-screen mode, offline 3D motion clips, and persistent local storage (regular Safari tabs may clear site data after 7 days of inactivity).
3. Use **Lift** for sets, warmups, timers and body metrics. **Progress** shows activity, streaks, check-ins, records and charts. Guided mode adds **Today** and the **Moves** library. High symptom ratings pause guided exercise. See [Health and safety](HEALTH_AND_SAFETY.md).
4. The Android package and local folder include offline media. The hosted web app caches its shell and posters, then caches motion clips (with iOS Safari byte-range playback support) as you use them. **Video** opens an external YouTube reference. **Settings → Updates** checks GitHub Releases on request.

## Daily guidance and local records

Choose **Auto** on Today to follow the remaining moves. Auto times each side and set, then previews the next exercise for 15 seconds. Switching away pauses the countdown. Resume when you’re ready. Skipping a move leaves it unlogged.

Rate soreness and stiffness from 0 to 5. A score of 3 limits guidance to a shorter routine. A score of 4 or 5 pauses guidance. On **Today**, choose **Accept** to keep that limit or **Ignore** to restore the scheduled routine. You can switch until your next check-in or local midnight, whichever comes first. Red flags still pause training and require a new check-in to clear.

**Settings** offers Bright, Dim and System themes, figure selection, Credits and Sources & Licenses. Records stay in IndexedDB with a limited local storage fallback. Each browser profile, origin and Android installation has separate storage. Clearing storage or uninstalling can permanently erase history. See [Privacy](PRIVACY.md).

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

- **Web / motion changes (OTA):** Bump `appVersion` in [web/data/exercises.json](web/data/exercises.json) and `versionCode`/`versionName` in [android/app/build.gradle.kts](android/app/build.gradle.kts) while keeping `minNativeVersionCode` unchanged. Installed APKs verify the manifest signature, SHA-256 file inventory and bundle hash, apply `goodstretch-ota.zip` in-app, and reload without an Android installer prompt (with automatic rollback if a bundle fails to boot twice).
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

The [split license](LICENSE) covers original software and documentation under MIT, motion clips and posters under CC BY-SA 4.0, and the 23 separate exercise illustrations under CC0 1.0 Universal. See [third-party notices](THIRD_PARTY_NOTICES.md) and [bundled credits](assets/motion/LICENSES.txt) for sources, modifications and Android library terms.

Read [Terms](TERMS.md), [Privacy](PRIVACY.md), [Health and safety](HEALTH_AND_SAFETY.md) and [Security](SECURITY.md). The [exercise programming notes](research/youtube-fitness-research.md) list external demonstrations.
