# GoodStretch Audit Fixes & Verification (`main`)

**2027-01-01 · Branch: `main`**  
All **19 applicable issues** on `main` (`ISS-01`–`ISS-10`, `ISS-13`–`ISS-15`, `ISS-17`–`ISS-18`, `ISS-21`–`ISS-24`) are fixed, regression-tested, and verified cleanly. See [ISSUES.md](ISSUES.md) for the full 25-issue cross-branch register.

> `ISS-11`, `ISS-12`, `ISS-19`, `ISS-20` apply only to `feat/community-2-4`; `ISS-16` and `ISS-25` apply only to `local/studio-coaches-apk`.

## Verification Summary

| Check | Result | Evidence |
|---|---|---|
| `npm run build` | **PASS** | `dist/index.html` = `284,872` bytes (`278.2 KB`, `< 300,000` budget) |
| `npm test` | **PASS (221/221)** | 198 baseline + 23 new regression tests, 0 failed/skipped |
| `npm run verify` | **PASS (9/9)** | Discovery (9 files), motion (92 clips + 92 posters), audio (4 packs), release packager, security & 288 byte-identical staged Android files |
| `npm run test:e2e` | **PASS** | Lift, cross-tab routine sync, Body Undo modal persistence, and safety flows |

## Fixes Applied on `main`

| ID | Changed Files | Fix Summary | Regression Test |
|---|---|---|---|
| `ISS-01` | `web/src/core/db.js`, `web/src/core/store.js`, `web/src/views/lift/routines.js` | Track offline custom-exercise & Lift-routine edits/deletions and merge by stable identity in the recovery transaction before deleting fallback storage. | `tests/unit/store-db.test.mjs` |
| `ISS-02` | `web/src/core/db.js`, `web/src/core/store.js`, `web/src/views/lift/routines.js`, `web/src/shell.js` | Apply Lift routine mutations transactionally against the latest durable list inside IDB, preserve IDs, broadcast committed edits, and refresh open pickers. | `tests/unit/store-db.test.mjs`, `tests/e2e/lift.spec.cjs` |
| `ISS-03` | `web/src/core/db.js` | Mark timed-out write transactions expired, call `tx.abort()`, and ignore delayed read callbacks so rejected writes cannot later commit. | `tests/unit/store-db.test.mjs` |
| `ISS-04` | `web/src/core/backup.js`, `web/data/locales/zh-Hant.json` | Reject blank IDs and duplicate IDs independently within `events` and `sets` before touching IndexedDB. | `tests/unit/backup.test.mjs` |
| `ISS-05` | `web/src/core/session.js`, `web/src/views/today.js` | Allow `lb-done` Replay selection under 3/5 stiffness `caution` while preserving `gentle: true`, `caution: true`, and `replayDay` so `currentDay` does not advance twice. | `tests/unit/check-in-limits.test.mjs` |
| `ISS-06` | `web/src/core/backup.js`, `web/src/views/lift/log.js`, `web/src/views/lift/routines.js`, `web/src/views/settings.js`, `web/data/locales/zh-Hant.json` | Validate numeric bounds (`barKg`, `currentDay`, `weightStep`, `warmupRest`), `sportPacks`, `custom`, `routines`, and `liftQueue` in `parseBackup()`, and guard `platePreview()` / picker rows. | `tests/unit/backup.test.mjs` |
| `ISS-07` | `web/src/ui/sheets.js`, `web/src/views/lift/body.js` | Re-append visible `#toast` inside `<dialog>` after `sheet()` redraws (returning to `document.body` on close) and check `[data-action="bodyTab"]` so Body Undo refreshes HISTORY & GRAPH too. | `tests/unit/audit.test.mjs`, `tests/e2e/lift.spec.cjs` |
| `ISS-08` | `web/src/core/deeplink.js` | Require `Object.hasOwn` lookups on `TAB_MAP`, `ROUTINE_ALIASES`, and `LANG_ALIASES` to prevent prototype keys (`constructor`, `__proto__`) resolving to functions/prototypes. | `tests/unit/discovery.test.mjs` |
| `ISS-09` | `web/src/core/backup.js` | Validate calendar dates via UTC round-trip across records, check-ins, assessments, decisions, and date-indexed preferences so impossible dates like `2026-02-29` fail. | `tests/unit/backup.test.mjs` |
| `ISS-10` | `web/src/core/backup.js`, `web/data/locales/zh-Hant.json` | Enforce the shared 5 MB UTF-8 byte limit on both serialization/export and parsing/restore. | `tests/unit/backup.test.mjs` |
| `ISS-13` | `web/sw.template.js` | Handle query-bearing same-scope shell navigations (`/?routine=unwind`, `/?move=E02`) network-first with canonical shell offline fallback while leaving static discovery subpaths untouched. | `tests/unit/discovery.test.mjs` |
| `ISS-14` | `web/src/core/db.js` | Close any late-arriving `indexedDB.open()` connection after open timeout. | `tests/unit/store-db.test.mjs` |
| `ISS-15` | `.gitattributes`, `tools/build_web.py`, `tools/motion_assets.py` | Enforce LF for packaged text in `.gitattributes` and normalize `.svg`, `.json`, and `LICENSES.txt` to LF during web/motion rendering. | `tests/unit/audit.test.mjs`, `tools/verify.py` |
| `ISS-17` | `web/src/core/deeplink.js`, `web/src/shell.js` | Strip consumed deep-link keys (`lang`, `routine`, `move`, `tab`) from search/hash via `history.replaceState` while preserving unrelated params. | `tests/unit/discovery.test.mjs` |
| `ISS-18` | `web/src/core/deeplink.js` | Merge query and hash parameters with query-first precedence so `#routine=...` survives referral query strings like `?utm_source=google`. | `tests/unit/discovery.test.mjs` |
| `ISS-21` | `web/src/shell.js`, `web/src/ui/auto-session.js`, `web/src/views/settings.js`, `web/data/locales/zh-Hant.json` | Add Traditional Chinese translations for all backup, DB, store, and calculator errors and localize user-facing toasts via `t()`. | `tests/unit/audit.test.mjs`, `tests/unit/auto.test.mjs` |
| `ISS-22` | `web/src/views/lift/track.js` | Enforce finite `0..10000 kg` bounds across set logging, Plates, and Warmup Ramp with localized validation feedback. | `tests/unit/lift-tools.test.mjs` |
| `ISS-23` | `web/styles.css` | Darken Bright-mode `--teal` to `#096E5B` and `--action` to `#076958` for >= 4.5:1 WCAG AA contrast across white, page, and tinted surfaces. | `tests/unit/audit.test.mjs` |
| `ISS-24` | `tests/unit/auto.test.mjs` | Normalize `\r\n` to `\n` before splitting `THIRD_PARTY_NOTICES.md` paragraphs so Windows CRLF checkouts pass. | `tests/unit/auto.test.mjs` |

## Council Round 1 Remediation (Round 2)

| R2 ID | Council Ref | Changed Files | Fix Summary | Regression Test |
|---|---|---|---|---|
| `R2-1` | `A-1` | `web/src/core/db.js` | Conservatively merge legacy pre-fix `fallbackDirty` `custom` & `routines` without `fallbackEdits` on upgrade. | `tests/unit/store-db.test.mjs` |
| `R2-3` | `A-3` | `web/src/core/db.js` | When write timeout fires after commit is irreversible (`tx.abort()` throws), wait for terminal `oncomplete`/`onabort`/`onerror`. | `tests/unit/store-db.test.mjs` |
| `R2-4` | `A-4` | `web/src/core/backup.js`, `web/data/locales/zh-Hant.json` | Validate Lift set fields (`tags` array of strings, `weightKg` `0..10000`, `reps`, `seconds`, `distance`, `calories`, `rpe`, `tag`, `warmup`, `notes`, `category`). | `tests/unit/backup.test.mjs` |
| `R2-7` | `N-2` | `web/src/core/session.js` | Preserve `completedDay` on reload/reopen after finishing a 3/5 stiffness caution routine so `currentDay` never double-advances. | `tests/unit/check-in-limits.test.mjs` |
| `R2-8` | `A-6` | `web/src/core/backup.js`, `web/data/locales/zh-Hant.json` | Reject duplicate record IDs across both `events` and `sets` (`seen` shared) so tombstones cannot hide unrelated history. | `tests/unit/backup.test.mjs` |
| `R2-10` | `C-2` | `web/src/core/db.js` | Match unseeded degraded offline routines by normalized name when ID is new, preserving the primary routine ID. | `tests/unit/store-db.test.mjs` |
| `R2-11` | `N-4`, `C-4` | `web/styles.css` | Update Bright-mode `--emerald: #096E5B` and `--teal-soft: rgba(9, 110, 91, 0.12)` for `>= 4.5:1` WCAG AA contrast on `.deltaPill.up`. | `tests/unit/audit.test.mjs` |
| `R2-12` | `N-6`, `C-5` | `web/styles.css`, `docs/audit/ISSUES.md`, `docs/audit/FIXES.md` | Keep Body toast docked across `TRACK`/`HISTORY`/`GRAPH` via `dialog:has([data-action="bodyTab"]) #toast` and align branch audit docs. | `tests/unit/audit.test.mjs` |

## Council Round 2 Remediation (Round 3)

| R3 ID | Council Ref | Changed Files | Fix Summary | Regression Test |
|---|---|---|---|---|
| `R3-3` / `R4-2` | `A-9` (P1) | `web/src/core/backup.js`, `web/src/core/rules.js`, `web/src/views/lift/body.js` | Validate `ev.meta` object shape and Body `metric` payloads (`meta.value`, `meta.unit`, bounds) before history replacement; filter malformed legacy `metric` rows inside `bodyHistory()` before delta math so `Body` (`TRACK`/`HISTORY`/`GRAPH`) and `Analysis -> LIFTS` never crash. | `tests/unit/backup.test.mjs` |
| `R3-4` | `C-R2-1` (P1) | `web/data/locales/zh-Hant.json` | Strip leaked private `fun`-pilot locale strings from `main` so compiled `dist/locales/zh-Hant.js` stays 100% public-clean. | `tests/unit/auto.test.mjs` |
| `R3-5` | `N-7`, `C-R2-2` (P3) | `docs/audit/ISSUES.md`, `docs/audit/FIXES.md` | Sync `dist/index.html` byte count (`284,784 B`) and branch-accurate audit status across `ISSUES.md` and `FIXES.md`. | `tools/verify.py` |
