# Security policy

## Supported releases

Security fixes target the latest stable release, starting with 4.1.0. Older builds and development packages do not receive separate fixes.

## Report privately

Use **Security → Report a vulnerability** on the project’s GitHub repository when available. Follow [GitHub’s private reporting instructions](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability). If that option is unavailable, request a private contact channel from the maintainer without including vulnerability details in a public issue.

Include the affected version, platform, impact and steps to reproduce using synthetic records. Omit personal health information, exported backups, signing keys and passwords. Please allow maintainers to investigate and prepare a fix before public disclosure.

## Update trust model

Android checks GitHub Releases only on request. Production builds pin an update public key and verify a detached ECDSA P-256 signature with SHA-256 over the exact manifest bytes. A missing key disables in-app updates. Release downloads use HTTPS with restricted GitHub hosts and redirects.

- For web assets, the updater verifies the ZIP checksum, expected paths, individual SHA-256 hashes and bundle hash. Pending bundles must confirm a successful startup. Failed launches can trigger rollback. Settings also offers a return to built-in assets.
- For native updates, the updater verifies the APK hash, package name, version and matching signing certificates before passing the APK to Android for installation. See [Android app signing](https://developer.android.com/studio/publish/app-signing).

Browser update checks display GitHub release information. A hosted web build relies on its serving origin and browser cache. Only install the initial APK or web files from a source you trust.

## Release maintainers

Keep the Android keystore and the separate update signing key outside the repository. Use the production signing checks in the [build instructions](README.md). Debug-signed APKs and unsigned manifests are for local testing only. Never include private keys, local settings, exports or personal logs in a release.
