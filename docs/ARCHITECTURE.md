# GoodStretch architecture

## Web runtime

[The builder](../tools/build_web.py) follows native ES imports from [app.js](../web/src/app.js). esbuild bundles the application into one inline IIFE and minifies the sectioned [theme stylesheet](../web/styles.css). The output targets Chrome 100 and Safari 15. Opening `dist/index.html` over `file://` requires no module fetches.

The first inline script assigns the escaped exercise catalog and motion variants to `window.APP_DATA`. [data.js](../web/src/core/data.js) reads this value once. The build rejects JSON in the application graph. The Traditional Chinese locale, formatted notices and standalone motion player load before the app script. CSP hashes cover both inline scripts in their final UTF-8 form.

The minified `styles.css` ships alongside the HTML in the browser, APK and OTA distributions. The stylesheet URL includes a content hash so older service workers allow the first request through. The current worker precaches that exact URL for offline use.

[The shell](../web/src/shell.js) binds rendering, navigation, storage notifications and tab refresh callbacks before boot. [Context](../web/src/core/context.js) exposes live bindings for the current database, snapshot and derived indexes, plus transient navigation and practice state. This lets views follow tab updates without importing the shell. [DOM helpers](../web/src/core/dom.js) centralize escaping, buttons and icons. The store queues writes and the database enforces durable safety checks. Settings and its two attribution views share primary navigation. The build embeds the notice paragraphs, source links and legal texts in a local script that also works over `file://`.

## Guided sessions

[Auto](../web/src/ui/auto-session.js) advances through active sets, side changes, rest and 15-second previews. Hiding the page pauses the current phase. [Prescriptions](../web/src/core/prescription.js) resolve rep ranges and tempo, exact holds, side counts and rest. Manual and Auto completion use the same [session transaction](../web/src/core/session.js). The database checks for existing moves and safety changes under its write lock.

Check-ins store `scale: 5`. Older ten-point scores are halved and rounded when read. A 3 selects gentle guidance and a 4 or 5 pauses guidance. Red flags and storage holds take priority.

## Lift

[Lift](../web/src/views/lift/) has a single view and action entry point in `index.js`. Its modules share transient selections through `state.js`. Only persisted workout data belongs in the store.

| Modules | Responsibility |
| --- | --- |
| `log.js`, `routines.js` | Calendar, daily sets, plate previews, exercise picker, templates and supersets |
| `track.js`, `sets.js` | Drafts, field validation, records, warmups, save, edit and delete |
| `charts.js`, `analytics.js`, `body.js` | Graphs and scrubbing, workout analysis and body measurements |

## Motion and Video

[Motion metadata](../data/motion/) maps scheduled variants to prescriptions and media digests. [The motion builder](../tools/motion_assets.py) checks media in [assets/motion](../assets/motion/), generates the public manifest and embeds it in the player for local files. Build-only prescriptions and registries stay outside the distribution.

The player uses direct video URLs on file origins. Hosted playback compares the fetched manifest to the embedded inventory and keeps up to three blob URLs in memory. The stage selects the correct figure, variation and working side. Each figure can include a Bright video and poster pair in its `bright/` subdirectory. Light mode selects it when present. Changing theme or figure disposes cached object URLs. Reduced motion and playback errors show the selected poster with a play button. Variations without compatible footage show a labeled base pose. External video requires a separate user action.

## Delivery and updates

- Pages publishes all of `dist/`. The service worker caches the shell and locale, preloads both figures’ posters, then caches requested clips and serves byte ranges. Shell and motion inventories have separate cache keys.
- Android stages the same runtime files except `sw.js`. The APK builder verifies the signature, size, inventory and exact bytes. Native source and signing configuration live separately from the web distribution.
- [Release packaging](../tools/build_release.py) uses the same file list for a reproducible OTA ZIP and hashes each entry. Production releases require the APK and a matching P-256 key pair. Android verifies the signed manifest before applying updates.

## Verification

`npm test` runs the [domain suites](../tests/unit/) for rules, Auto, Lift, progress, persistence, safety, UI flows, motion, sharing, timers, localization and Android security. [Fixtures](../tests/unit/_fixtures.mjs) set the Node catalog before importing rules. [The harness](../tests/unit/_harness.mjs) bundles a [test entry](../tests/unit/_client.mjs) once per UI suite and creates an isolated browser environment per simulated tab. Tests can share a database while keeping independent app state.

[Browser tests](../tests/e2e/) run against the generated app. [Verification](../tools/verify.py) checks module coverage, cycles, syntax, the 300,000-byte HTML limit and CSP. It also rebuilds and stages in temporary directories, compares runtime files byte for byte and exercises release packaging.
