# GoodStretch Audit Fixes & Verification

**2027-01-01 · Branch: `main`**  
All **19 applicable issues** on `main` (`ISS-01`–`ISS-10`, `ISS-13`–`ISS-15`, `ISS-17`–`ISS-18`, `ISS-21`–`ISS-24`) are fixed, regression-tested, and verified cleanly. See [ISSUES.md](ISSUES.md) for the full 25-issue cross-branch register.

> `ISS-11`, `ISS-12`, `ISS-19`, `ISS-20` apply only to `feat/community-2-4`; `ISS-16` and `ISS-25` apply only to the local build (L).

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
| `R3-4` | `C-R2-1` (P1) | `web/data/locales/zh-Hant.json` | Remove non-public locale strings from `main` so compiled `dist/locales/zh-Hant.js` stays 100% public-clean. | `tests/unit/auto.test.mjs` |
| `R3-5` | `N-7`, `C-R2-2` (P3) | `docs/audit/ISSUES.md`, `docs/audit/FIXES.md` | Sync `dist/index.html` byte count (`284,784 B`) and branch-accurate audit status across `ISSUES.md` and `FIXES.md`. | `tools/verify.py` |

## Community fixes (`feat/community-2-4`)

Summary of all 16 fixes applied on `feat/community-2-4`, mapped to changed files, regression tests, and verification results.

### Fix Mapping

| ID | Files Changed | Fix Summary | Regression Test (`tests/unit/audit-fixes.test.mjs`) |
|---|---|---|---|
| `ISS-01` | `web/src/core/db.js`, `web/src/core/store.js`, `web/src/views/lift/routines.js` | Track explicit offline edits (`customEdits`, `routineEdits`, `routineDeleted`) during degraded fallback commits and merge offline `custom` exercises (by `exercise` name) and Lift `routines` (by `id` or normalized name) into durable state inside `mergeHistory()` before removing the fallback record. | `ISS-01 offline recovery merges custom exercises and Lift routines without losing primary items` |
| `ISS-02` | `web/src/views/lift/routines.js`, `web/src/core/store.js`, `web/src/core/db.js`, `web/src/shell.js` | Route `saveRoutine()` and `saveCustom()` through `editPref()` so concurrent tabs mutate the latest durable `routines`/`custom` arrays inside the IDB write transaction; add `"routines"` and `"custom"` to `sharedPrefs` for cross-tab notifications and open-sheet refresh. | `ISS-02 concurrent tabs preserve both Lift routines via editPref and cross-tab refresh` |
| `ISS-03` | `web/src/core/db.js` | Abort timed-out IDB transactions (`try { tx.abort?.(); } catch {}`), track an `aborted` flag in `commitLocked()` so delayed `prior.onsuccess` callbacks cannot issue `put`/`write`, and settle `finished(tx)` once. | `ISS-03 timed-out IndexedDB write aborts tx and prevents delayed onsuccess puts` |
| `ISS-05` | `web/src/core/session.js`, `web/src/views/today.js` | Permit `practice.selection === "lb-done"` when `cards[0].caution && done` is true, preserving `replayDay: done.meta.day`, `gentle: true`, and `caution: true` so Replay re-runs Day N without double-advancing `currentDay`. | `ISS-05 replay after 3/5 stiffness caution shorter routine keeps lb-done and does not double-advance currentDay` |
| `ISS-06` | `web/src/core/backup.js`, `web/src/views/lift/log.js` | Validate preference types and bounds in `parseBackup()` (`barKg` `0..10000`, `currentDay` int `1..30`, `weightStep` `>0..1000`, `warmupRest` int `0..3600`, `sportPacks` boolean map, enums/booleans); guard `platePreview()` against invalid/out-of-range `barKg`. | `ISS-06 parseBackup rejects out-of-bounds prefs and platePreview guards negative barKg` |
| `ISS-07` | `web/src/ui/sheets.js`, `web/src/views/lift/body.js` | Re-append visible `#toast` (`!toastEl.hidden`) inside `<dialog>` after `sheet()` updates `dialog.innerHTML`, returning it to `document.body` in `closeSheet()`; check `$('[data-action="bodyTab"]', dialog)` in Body Undo so `HISTORY` and `GRAPH` refresh too. | `ISS-07 open sheet re-render keeps visible #toast inside dialog and Body Undo refreshes HISTORY and GRAPH` |
| `ISS-09` | `web/src/core/backup.js` | Replace regex-only date checks with `validDate()` using `formatShortDate()` calendar round-trip validation across `events`, `assess` `meta.date`, `sets`, `liftQueue`, `limitDecision`, `safetyReport`, `skiDate`, `lastWelcomeDate`, `lastDate`, and `backupFilename()`. | `ISS-09 parseBackup rejects impossible calendar dates and accepts valid leap days` |
| `ISS-11` | `web/src/core/csv.js`, `web/src/views/settings.js`, `web/data/locales/zh-Hant.json` | Add `exportLiftCsvParts(sets, maxBytes = MAX_CSV_BYTES)` to split exports exceeding 5 MB into valid, header-prefixed `<= 5 MB` UTF-8 CSV parts with preserved `set_order` (throwing localized `CSV exceeds 5 MB` if a single row exceeds the cap); support multi-part download/share on web and part-by-part share sheet on Android. | `ISS-11 Lift CSV export splits oversized history into <= 5 MB header-prefixed round-trippable parts` |
| `ISS-12` | `web/src/core/csv.js`, `web/data/locales/zh-Hant.json` | Reject duplicate recognized normalized header column names in `parseImportCsv()` with localized `Error(t("CSV contains duplicate column headers"))`. | `ISS-12 parseImportCsv rejects duplicate recognized normalized column headers` |
| `ISS-14` | `web/src/core/db.js` | Mark `indexedDB.open()` settled on timeout and attach a close handler to `request.onsuccess` so any late-arriving `IDBDatabase` connection is immediately closed. | `ISS-14 late indexedDB.open() closes connection if open already timed out` |
| `ISS-15` | `tools/build_web.py`, `tools/motion_assets.py`, `.gitattributes` | Normalize packaged text assets (`icons/logo.svg`, `manifest.json`, `audio/manifest.json`, `motion/LICENSES.txt`) to LF when writing to `dist/` and enforce `eol=lf` in `.gitattributes`. | `ISS-15 build normalizes packaged text assets to LF and .gitattributes enforces LF` |
| `ISS-19` | `web/src/views/today.js`, `web/src/ui/sheets.js` | Render `.cueArea` and the `How to` help button for custom stretch moves that define `move.cue`, keeping cues visible in Video view and making `sheetActions.help()` reachable. | `ISS-19 custom stretch move shows cueArea and reachable How to help sheet` |
| `ISS-20` | `web/src/views/stretch.js`, `web/src/shell.js` | Catch the cross-tab deleted routine case explicitly in `persist()`, refreshing Quick Routines (or closing the sheet if sessions are unavailable) and showing the localized `t("This routine is no longer available.")` toast. | `ISS-20 saving a custom routine deleted in another tab shows localized toast and refreshes Quick Routines` |
| `ISS-21` | `web/src/core/backup.js`, `web/src/core/csv.js`, `web/src/core/db.js`, `web/src/core/store.js`, `web/src/shell.js`, `web/src/ui/auto-session.js`, `web/src/views/settings.js`, `web/src/views/lift/index.js`, `web/data/locales/zh-Hant.json` | Add Traditional Chinese (`zh-Hant`) translations for all core error messages (including `backup.js`, `csv.js`, `db.js`, `store.js`, `lift-tools.js`), localize at source where acyclic, and pass error messages through `t()` in `shell.js` and view toast handlers. | `ISS-21 all core error strings have zh-Hant translations and translate in zh-Hant mode` |
| `ISS-22` | `web/src/views/lift/track.js`, `web/src/core/csv.js`, `web/src/core/backup.js`, `web/data/locales/zh-Hant.json` | Enforce `0..10000 kg` in `strengthFields()`, `plates()`, `ramp()`, `parseImportCsv()`, and `parseBackup()` with localized `t("Use 0–10000 kg")` errors instead of uncaught `RangeError`. | `ISS-22 weights over 10000 kg are rejected in strengthFields, plates, ramp and parseImportCsv` |
| `ISS-23` | `web/styles.css` | Darken Bright-mode `--teal` (`#0D8A72` -> `#096E5B`), `--action` (`#087966` -> `#076958`), `--teal-soft`, and `--emerald` (`#096E5B`) so all small-text controls exceed 4.5:1 WCAG AA contrast across light surfaces. | `ISS-23 Bright-mode --teal, --action and --emerald meet WCAG AA 4.5:1 contrast` |

### Council Round 1 Findings Resolved (Round 2)

| ID | Council Ref | Files Changed | Fix Summary | Regression Test (`tests/unit/audit-fixes.test.mjs`) |
|---|---|---|---|---|
| `R2-2` | P1 (`A-2`) | `web/src/core/db.js` | Execute offline fallback recovery merging (`customEdits`, `routineEdits`, `routineDeleted`, `stretchRoutines`, `exerciseNotes`, `plateInventory`, events, sets, and legacy fallbacks) inside the IndexedDB `readwrite` transaction against the latest `prior.result.value` / `events` / `sets` and return the final merged durable snapshot so concurrent tab saves are never overwritten. | `R2-2 offline recovery merges inside IDB write tx without overwriting concurrent tab routine` |
| `R2-3` | P1 (`A-3`) | `web/src/core/db.js` | In `finished(tx, onTimeout)`, call `tx.abort()` first; only mark aborted and reject with `Storage transaction timed out` when `tx.abort()` succeeds cleanly. If `tx.abort()` throws (e.g. `InvalidStateError` when committing/committed), wait for terminal `oncomplete` (resolve) or `onabort`/`onerror` (reject). | `R2-3 IDB write timeout after writes issued resolves cleanly when abort() throws and oncomplete fires` |
| `R2-5` | P1 (`A-5`) | `web/src/core/csv.js` | Group rows sharing the same `signature(s)` (preserving first-seen group order and pre-computed `set_order`) inside `exportLiftCsvParts()` so identical repeated sets remain in the same CSV part whenever the group fits within `maxBytes` (with clean splitting fallback if a single group alone exceeds `maxBytes`). | `R2-5 multipart CSV export/import preserves repeated sets across split boundary and stays idempotent` |
| `R2-7` | P1 (`N-2`) | `web/src/core/session.js`, `web/src/views/today.js` | Remove `!cards[0].caution` from `activeSession()`'s completion guard and return `{completedDay: done.meta.day, cards, card: cards[0]}` so Day N caution completion persists across reload / second tab with `Review check-in`, and Replay stays on `lb-done` without double-advancing `currentDay`. | `R2-7 caution completion persists across reload/second tab and Replay does not advance currentDay` |
| `R2-8` | P2 (`A-6`) | `web/src/core/backup.js` | Keep a single shared `seen` Set across both `events` and `sets` in `parseBackup()` (removing `seen.clear()`) so cross-store ID collisions (`event.id === set.id`) are rejected before restore. | `R2-8 parseBackup rejects cross-store ID collision between events and sets` |
| `R2-9` | P2 (`A-7`/`N-3`/`C-3`) | `web/src/views/settings.js`, `web/src/core/backup.js`, `web/data/locales/zh-Hant.json` | Cap Settings `weightStep` at `0 < n <= 1000` with localized `t("Enter a positive increment up to 1000")` (`zh-Hant.json`), and reject blank/whitespace-only routine names and blank/non-string/forbidden/duplicate routine IDs in `parseBackup()`. | `R2-9 Settings caps weightStep at 1000 and parseBackup validates routine names and IDs` |
| `R2-10` | P2 (`C-2`) | `web/src/core/db.js`, `web/src/views/lift/routines.js` | Key custom exercise deduplication, `customEdits` tracking, offline recovery merging, and `saveCustom()` by `ex.exercise.toLowerCase()` so case-split duplicates merge cleanly. | `R2-10 case-split custom exercise merges cleanly on offline recovery without duplicates` |
| `R2-12` | P3 (`N-6`/`C-5`) | `web/styles.css`, `docs/audit/ISSUES.md`, `docs/audit/FIXES.md` | Anchor body dialog toast CSS with `dialog:has([data-action="bodyTab"]) #toast` across `TRACK`/`HISTORY`/`GRAPH`; correct `ISS-08` (`P2`), `ISS-24`–`ISS-25` (`P3`), and `ISS-16`/`ISS-25` (local build only) in `ISSUES.md`; update `FIXES.md`. | `R2-12 styles.css anchors body dialog toast via data-action=bodyTab` |

### Council Round 2 Findings Resolved (Round 3)

| ID | Council Ref | Files Changed | Fix Summary | Regression Test (`tests/unit/audit-fixes.test.mjs`) |
|---|---|---|---|---|
| `R3-1` | P1 (`A-5` + P2 order) | `web/src/core/csv.js` | Split `exportLiftCsvParts()` strictly in chronological order (preserving `set_order` `1..N` and exact set sequence like `100, 90, 100 kg`) and make `occurrences()` / `consumeOccurrence()` match `(signature, setOrder)` first before unordered legacy sets so 5,500 identical 1,000-char sets restore losslessly across split parts and remain 100% idempotent on re-import. | `A-5 multipart CSV preserves 5,500 identical 1000-char sets and exact chronological set order` |
| `R3-2` | P1 (`A-8`) | `web/src/core/db.js` | Seed `customEdits` / `routineEdits` from existing legacy dirty fallback records when a user performs another offline edit after upgrading so pre-fix offline additions survive recovery alongside new offline and primary rows. | `A-8 legacy pre-fix dirty fallback additions survive a subsequent post-upgrade offline edit and recovery` |
| `R3-3` | P1 (`A-9`) | `web/src/core/backup.js`, `web/src/core/rules.js`, `web/src/views/lift/body.js` | Validate `ev.meta` object structure and Body `metric` payloads (`meta.value`, `meta.unit`, bounds) before replacing history in `parseBackup()`, and filter malformed legacy metric rows inside `bodyHistory()` before delta math so `Body` (`TRACK`/`HISTORY`/`GRAPH`) and `Analysis -> LIFTS` never crash. | `A-9 malformed Body metric events are rejected before replacing history` |

### Council Round 3 Findings Resolved (Round 4)

| ID | Council Ref | Files Changed | Fix Summary | Regression Test (`tests/unit/audit-fixes.test.mjs`) |
|---|---|---|---|---|
| `R4-1` | P1 (`A-5` residual) | `web/src/core/csv.js` | Always export monotonic 1-based `set_order` (`n`) per `(date, exercise)` in `csvRows()` instead of `s.setOrder ?? n` so same-day Strong sessions resetting `Set Order = 1` never collide across a 5 MiB multipart split. | `A-5 R4 Strong same-day sessions resetting Set Order to 1 preserve all 4,998 rows across multipart split` |
| `R4-2` | P1 (`A-9` residual) | `web/src/core/rules.js` | Filter malformed `metric` events (`!e.meta \|\| !Number.isFinite(e.meta.value)`) inside `bodyHistory()` before computing deltas so pre-existing corrupt IndexedDB records cannot crash `bodySheet()` or `analytics.js` (`Analysis -> LIFTS`). | `A-9 malformed Body metric events are rejected before replacing history` |

### Verification

All verification suites executed inside the `feat/community-2-4` worktree:

| Command | Result | Details |
|---|---|---|
| `npm run build` | PASS | `dist/index.html` = 268,993 bytes (< 300,000 byte budget) |
| `npm test` | PASS (265/265) | 237 baseline unit tests + 16 Round 1 `ISS-*` tests + 8 Round 2 `R2-*` tests + 3 Round 3 `A-5`/`A-8`/`A-9` tests + 1 Round 4 `A-5` Strong regression test in `tests/unit/audit-fixes.test.mjs` |
| `npm run verify` | PASS (8/8) | `test_assets`, `test_audio`, `test_audio_mutations`, `test_bright_media`, `test_distribution`, `test_pwa`, `test_release`, `test_security` |
| `npm run test:e2e` | PASS (13/13) | Playwright end-to-end flows (`tests/e2e/lift.spec.cjs`) |
| `npm run test:motion` | PASS (13/13) | Playwright motion, audio, locale & theme flows (`tests/e2e/motion.spec.cjs`) |
