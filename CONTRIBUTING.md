# Contributing to GoodStretch

1. Follow the [setup instructions](README.md#build-and-verify). Use a separate browser profile with synthetic records for testing.
2. Edit source under `web/`, `assets/`, `data/motion/`, `tools/` or `android/`. Rebuild with `npm run build`. Keep generated files, signing material, personal records and studio sources out of pull requests.
3. Run `npm test` and `npm run verify`. For UI or playback changes, run `npm run test:e2e` and `npm run test:motion` with Chrome installed. Describe any checks you could not run.
4. Include a regression test for bug fixes. Check English and Traditional Chinese for new user-facing text. Keep exercise guidance behind the first-use, tracking-only and check-in guards.
5. Explain the change and its effects on offline use, saved data and Android updates. Include screenshots for visual changes with sample data only.

Read [LICENSE](LICENSE) and [third-party notices](THIRD_PARTY_NOTICES.md) before contributing media. Report security issues through [SECURITY.md](SECURITY.md).
