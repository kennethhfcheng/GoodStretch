# GoodStretch architecture

## Web runtime

[The builder](../tools/build_web.py) follows native ES imports from [app.js](../web/src/app.js). esbuild bundles the application into one inline IIFE and minifies the sectioned [Warm Atelier stylesheet](../web/styles.css). The output targets Chrome 100 and Safari 15. Opening `dist/index.html` over `file://` requires no module fetches.

The first inline script assigns the escaped exercise catalog, motion variants and art inventory to `window.APP_DATA`. [data.js](../web/src/core/data.js) reads this value once. The build rejects JSON in the application graph. The Traditional Chinese locale and standalone motion player load before the app script. CSP hashes cover both inline scripts in their final UTF-8 form.

[The shell](../web/src/shell.js) binds rendering, navigation, storage notifications and tab refresh callbacks before boot. [Context](../web/src/core/context.js) exposes live bindings for the current database, snapshot and derived indexes, plus transient navigation and practice state. This lets views follow a restore without importing the shell. [DOM helpers](../web/src/core/dom.js) centralize escaping, buttons and icons. The store queues writes and the database enforces durable safety and restore checks. [Backup validation](../web/src/io/backup.js) checks preferences, progress, workout data and history before Settings stages a replacement.

## Lift

[Lift](../web/src/views/lift/) has a single view and action entry point in `index.js`. Its modules share transient selections through `state.js`. Only persisted workout data belongs in the store.

| Modules | Responsibility |
| --- | --- |
| `log.js`, `routines.js` | Calendar, daily sets, plate previews, exercise picker, templates and supersets |
| `track.js`, `sets.js` | Drafts, field validation, records, warmups, save, edit and delete |
| `charts.js`, `analytics.js`, `body.js` | Graphs and scrubbing, workout analysis and body measurements |

## Motion and Form

[Motion metadata](../data/motion/) maps scheduled variants to prescriptions and media digests. [The motion builder](../tools/motion_assets.py) checks media in [assets/motion](../assets/motion/), generates the public manifest and embeds it in the player for local files. Build-only prescriptions and registries stay outside the distribution.

The player uses direct video URLs on file origins. Hosted playback compares the fetched manifest to the embedded inventory and keeps up to three blob URLs in memory. The stage selects the correct figure, variation and working side. Form uses a matching still or a Male illustration with an optional CSS glow. Reduced motion starts with Form. External video requires a separate user action.

## Delivery and updates

- Pages publishes all of `dist/`. The service worker caches the shell and locale, preloads Form assets, then caches requested clips and serves byte ranges. Shell and motion inventories have separate cache keys.
- Android stages the same runtime files except `sw.js`. The APK builder verifies the signature, size, inventory and exact bytes. Native source and signing configuration live separately from the web distribution.
- [Release packaging](../tools/build_release.py) uses the same file list for a reproducible OTA ZIP and hashes each entry. Production releases require the APK and a matching P-256 key pair. Android verifies the signed manifest before applying updates.

## Verification

`npm test` runs the [domain suites](../tests/unit/) for rules, CSV, Lift, progress, persistence, safety, UI flows, motion, sharing, timers, backup and localization, and Android security. [Fixtures](../tests/unit/_fixtures.mjs) set the Node catalog before importing rules. [The harness](../tests/unit/_harness.mjs) bundles a [test entry](../tests/unit/_client.mjs) once per UI suite and creates an isolated browser environment per simulated tab. Tests can share a database while keeping independent app state.

[Browser tests](../tests/e2e/) run against the generated app. [Verification](../tools/verify.py) checks module coverage, cycles, syntax, the 300,000-byte HTML limit and CSP. It also rebuilds and stages in temporary directories, compares runtime files byte for byte and exercises release packaging.
