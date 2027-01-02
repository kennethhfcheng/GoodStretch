# GoodStretch issue register

The original audit covered 25 issues across four revisions. The table separates those revisions from later fixes. This branch received all applicable Round 1, Round 2, and Round 3 fixes and verification described in [FIXES.md](FIXES.md).

| Code | Audited branch | Original revision | Applicable issues | Later audit fixes |
|---|---|---|---:|---|
| M | `main` | `8b9b6d8` | 19 | `3652b05` |
| L | Local build | `49523e0` with local E02 edits | 21 | Local working tree |
| F | `feat/community-2-4` | `10d251e` | 16 | `fdaf7f5` |
| A | `t3/implement-features-2-4-on-feat-community` | `2fd4a13` | 15 | `b4a8c04` |

Paths starting with `core/`, `views/` or `ui/` are relative to `web/src/`. “All” covers all four original revisions. Only F included Lift CSV and custom stretches. A lacked those features at the audited revision. M and L included discovery links.

## Studio Council Round 1 findings resolved in Round 2

These eight follow-ups refine the original issues below. They do not change the original counts.

| Round 2 | Council | Priority | Original issue | Reproduction before Round 2 |
|---|---|---|---|---|
| R2-1 | A-1 | P1 | ISS-01 | Reconnect with a dirty snapshot created before edit tracking. Previously unknown exercises and routines disappear. |
| R2-3 | A-3 | P1 | ISS-03 | Delay the completion event past the timeout after a write starts committing. The app reports failure even though the transaction succeeds. |
| R2-4 | A-4 | P1 | ISS-06 | Restore a set with `tags: {}`. Today, Lift or Progress can fail when reading the set. |
| R2-7 | N-2 | P1 | ISS-05 | Reopen after a 3/5 caution completion. Day 2 appears in place of the Day 1 completion, allowing another advance. |
| R2-8 | A-6 | P2 | ISS-04 | Restore an activity and set with the same ID, then delete one. The shared deletion record hides both. |
| R2-10 | C-2 | P2 | ISS-01 | Save an existing routine name in a degraded tab with no library. Recovery appends a second ID for that name. |
| R2-11 | N-4, C-4 | P2 | ISS-23 | Check Bright emerald text against the green increase pill. Small text falls below 4.5 to 1. |
| R2-12 | N-6, C-5 | P3 | ISS-07, audit notes | Switch Body from Track to History or Graph. Undo loses its in-dialog positioning. The audit also needed to distinguish branch revisions and results. |

## P1 · Data integrity, safety state and blocked controls

| ID | Branches | Location | Reproduction | Impact |
|---|---|---|---|---|
| ISS-01 | All | `core/db.js` | Save a custom exercise and a Lift routine with IndexedDB unavailable. Reopen with an existing primary database. | Recovery clears local fallback data without copying the library edits. |
| ISS-02 | All | `views/lift/routines.js`, `core/store.js`, `core/db.js` | Open two tabs before either saves. Save a different routine in each. | The last array written drops the first tab’s routine. |
| ISS-03 | All | `core/db.js` | Delay the state read in a write transaction beyond four seconds, then release it. | A write reported as failed can land later and be duplicated on retry. |
| ISS-04 | M, L, A | `core/backup.js` | Restore two activities or two sets with identical IDs. | IndexedDB overwrites one row while the reported count includes both. |
| ISS-05 | All | `core/session.js`, `views/today.js` | Accept a 3/5 stiffness limit, finish the shorter routine, tap Replay and finish again. | Replay uses the next day and advances the program twice. |
| ISS-06 | All | `core/backup.js`, `views/lift/log.js`, `views/lift/routines.js` | Restore a negative bar weight and open a weighted workout, or supply a routine with invalid names. | An invalid setting can break the day log or routine picker. Queue and routine gaps applied on M, L and A. |
| ISS-07 | All | `ui/sheets.js`, `views/lift/body.js` | Save a measurement, switch to History or Graph, then try Undo. | The modal covers Undo. Even a successful undo leaves those tabs stale. |

## P2 · Validation, offline behavior, packaging and usability

| ID | Branches | Location | Reproduction | Impact |
|---|---|---|---|---|
| ISS-08 | M, L | `core/deeplink.js` | Open `?tab=constructor` or `?tab=__proto__`. | Inherited properties can be selected as a tab and break navigation. |
| ISS-09 | All | `core/backup.js` | Supply `2026-02-29` as a date in a record or queue. | Invalid calendar entries can be hidden or attributed to the wrong day. |
| ISS-10 | M, L, A | `core/backup.js`, `views/settings.js` | Export a large history with multibyte notes and restore it. | Export can produce a file over the restore limit. |
| ISS-11 | F | `core/csv.js`, `views/settings.js` | Export a Lift CSV larger than 5 MB. | The same importer rejects the exported data. |
| ISS-12 | F | `core/csv.js` | Import CSV with repeated recognized headers. | Later columns silently replace earlier values. |
| ISS-13 | M, L | `web/sw.template.js`, `tools/build_discovery.py` | Install online and open `/?routine=unwind` or `/?move=E02` offline. | The query bypasses the cached app shell. |
| ISS-14 | All | `core/db.js` | Delay opening the database beyond the timeout and then complete it. | An orphaned connection can block future schema upgrades. |
| ISS-15 | All | `tools/build_web.py`, `tools/motion_assets.py` | Build with LF and CRLF checkouts of the same logo, manifest and notices. | Different packaged bytes change the release hash. |
| ISS-16 | L | `dist/`, local APKs | Compare packaged files with a clean render and the current E02 sources. | Installed packages can show outdated code or movements. |
| ISS-17 | M, L | `web/src/shell.js` | Launch with a language or tab query, change it and reload. | The launch intent overrides later choices again. |
| ISS-18 | M, L | `core/deeplink.js` | Visit `?utm_source=google#routine=unwind`. | Unrelated query keys suppress valid fragment values. |
| ISS-19 | F | `views/today.js`, `ui/sheets.js` | Switch a custom stretch from Cue to Video and look for How to. | The cue disappears and help is unreachable. |
| ISS-20 | F | `views/stretch.js`, `web/src/shell.js` | Delete a custom stretch routine in one tab while editing it in another. Save the stale edit. | The editor stays open without feedback. |
| ISS-21 | All | `core/backup.js`, `core/db.js`, `core/lift-tools.js`, `web/src/shell.js` | In Traditional Chinese, restore invalid JSON or trigger a storage or load guard. | English errors interrupt localized flows. |
| ISS-22 | All | `views/lift/track.js` | Enter over 10,000 kg or the equivalent in pounds and use Plates or Ramp. | Logging accepts a weight outside the calculators’ range. CSV import on F shares the gap. |
| ISS-23 | All | `web/styles.css` | Measure Bright teal and action text on cards, the page and tinted controls. | Some small text falls below the AA contrast ratio of 4.5 to 1. |

## P3 · Platform tests and branding

| ID | Branches | Location | Reproduction | Impact |
|---|---|---|---|---|
| ISS-24 | M, L, A | `tests/unit/auto.test.mjs` | Run the notice translation test with CRLF Markdown. | Carriage returns cause false missing-translation failures. |
| ISS-25 | L | `core/i18n.js`, `tools/build_web.py` | Launch the local build or change its language. | The standard app title replaces the local title. |

## Community issues (`feat/community-2-4`)

Canonical issue ledger (`ISS-01`–`ISS-25`) audited for `feat/community-2-4`, noting branch applicability and severity. Issues marked **N/A on `feat/community-2-4`** were either already resolved by prior commits on `feat/community-2-4` or apply exclusively to `main` / the local build (L).

### Summary Table

| ID | Severity | Area | Status on `feat/community-2-4` | Summary |
|---|---|---|---|---|
| `ISS-01` | P1 | Storage | Applicable (Fixed) | Offline recovery (`db.js` `mergeHistory`) loses offline `custom` exercises & Lift `routines` |
| `ISS-02` | P1 | Storage | Applicable (Fixed) | Concurrent tabs overwrite saved Lift `routines` instead of merging via `editPref()` |
| `ISS-03` | P1 | Storage | Applicable (Fixed) | Timed-out IndexedDB write transaction can commit later without `tx.abort()` / aborted guard |
| `ISS-04` | P1 | Storage/State | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-05` | P1 | State/Safety | Applicable (Fixed) | Replay after 3/5 stiffness `caution` shorter routine ignores `lb-done` and advances `currentDay` twice |
| `ISS-06` | P1 | Validation/State | Applicable (Fixed) | Unvalidated backup prefs (`barKg`, `currentDay`, `weightStep`, `warmupRest`, `sportPacks`) crash `liftView()` on restore |
| `ISS-07` | P1 | UX/UI/State | Applicable (Fixed) | Re-rendering an open sheet traps `#toast` behind `<dialog>`, and Body Undo skips refresh on HISTORY/GRAPH |
| `ISS-08` | P2 | Validation | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-09` | P2 | Validation | Applicable (Fixed) | Impossible calendar dates (e.g. `2026-02-29`) accepted in JSON backups |
| `ISS-10` | P2 | Feature/State | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-11` | P2 | Feature | Applicable (Fixed) | Lift CSV export can exceed `parseImportCsv()`'s 5 MB (`MAX_CSV_BYTES`) round-trip import limit |
| `ISS-12` | P2 | Validation | Applicable (Fixed) | Duplicate normalized CSV headers silently overwrite earlier columns during import |
| `ISS-13` | P2 | Storage/State | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-14` | P2 | Storage | Applicable (Fixed) | Late `indexedDB.open()` after timeout leaks unmanaged `IDBDatabase` connection |
| `ISS-15` | P2 | Build | Applicable (Fixed) | CRLF vs LF line endings on packaged text assets change OTA/APK release bundle hashes |
| `ISS-16` | P2 | Feature/UI | N/A on `feat/community-2-4` | local build only |
| `ISS-17` | P2 | Feature/UI | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-18` | P2 | Feature/UI | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-19` | P2 | UX/UI/Feature | Applicable (Fixed) | Custom stretch move `cue` disappears in Video view and `How to` help sheet is unreachable |
| `ISS-20` | P2 | UX/UI/State | Applicable (Fixed) | Saving a custom stretch routine deleted in another tab fails silently (`AbortError` swallowed) |
| `ISS-21` | P2 | i18n | Applicable (Fixed) | Untranslated English error toasts shown in `zh-Hant` mode across core modules and shell |
| `ISS-22` | P2 | Feature/UX | Applicable (Fixed) | Lift & CSV accept weights `> 10000 kg`, then Warmup Ramp & Plate Calculator throw `RangeError` |
| `ISS-23` | P2 | A11y/UX | Applicable (Fixed) | Bright-mode `--teal` (`#0D8A72`) and `--action` (`#087966`) fail WCAG AA 4.5:1 small-text contrast |
| `ISS-24` | P3 | Platform/Other | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-25` | P3 | Platform/Other | N/A on `feat/community-2-4` | local build only |

---

### Detailed Applicable Issues (`feat/community-2-4`)

#### P1 Issues

##### `ISS-01` — Offline recovery loses `custom` exercises & Lift `routines`
- **Affected files:** `web/src/core/db.js`, `web/src/core/store.js`, `web/src/views/lift/routines.js`
- **Root cause:** `mergeHistory()` during IndexedDB recovery merged `stretchRoutines`, `exerciseNotes`, and `plateInventory`, but ignored `custom` exercises and Lift `routines` created or modified while running on `localStorage` fallback storage. Once recovery deleted `goodstretch_v4_fallback`, those offline edits were permanently lost.

##### `ISS-02` — Concurrent tabs overwrite saved Lift `routines`
- **Affected files:** `web/src/views/lift/routines.js`, `web/src/core/store.js`, `web/src/core/db.js`, `web/src/shell.js`
- **Root cause:** `routineActions.saveRoutine()` mutated `state.routines` directly and persisted the full array via `savePrefs("routines")`, clobbering routines saved in another tab. Additionally, `routines` and `custom` were absent from `sharedPrefs`, so other tabs were neither notified nor refreshed.

##### `ISS-03` — Timed-out IndexedDB write can commit later
- **Affected files:** `web/src/core/db.js`
- **Root cause:** `finished(tx)` rejected on a 4-second timeout without aborting the `IDBTransaction`, and `prior.onsuccess` had no aborted/settled guard. A slow IndexedDB transaction could reject to the caller and still execute `store.put(...)` and commit afterward.

##### `ISS-05` — Replay after 3/5 stiffness `caution` shorter routine ignores `lb-done` and advances `currentDay` twice
- **Affected files:** `web/src/core/session.js`, `web/src/views/today.js`
- **Root cause:** `activeSession()` unconditionally cleared `chosen` whenever `cards[0].caution` was true, forcing `practice.selection === "lb-done"` back to `id = "lb"` with `state.currentDay` and no `replayDay`. Completing Replay therefore advanced `currentDay` a second time.

##### `ISS-06` — Unvalidated backup prefs crash `liftView()` on restore
- **Affected files:** `web/src/core/backup.js`, `web/src/views/lift/log.js`
- **Root cause:** `parseBackup()` copied numeric and object preferences (`barKg`, `currentDay`, `weightStep`, `warmupRest`, `sportPacks`) without type or range validation. Restoring e.g. `barKg: -100` caused `platePreview()` to pass a negative bar weight into `solvePlates()`, throwing `RangeError` and crashing `liftView()`.

##### `ISS-07` — Re-rendering an open sheet traps `#toast` behind `<dialog>`, and Body Undo skips refresh on HISTORY/GRAPH
- **Affected files:** `web/src/ui/sheets.js`, `web/src/views/lift/body.js`
- **Root cause:** `sheet()` moved `#toast` back to `document.body` before replacing `dialog.innerHTML` and never re-attached it to `dialog` if it was still visible, trapping interactive Undo toasts behind the modal top layer. In `body.js`, the Undo callback checked `$("#bodyweight")`, which only exists on the `TRACK` tab, leaving `HISTORY` and `GRAPH` stale after Undo.

#### P2 Issues

##### `ISS-09` — Impossible calendar dates accepted in backups
- **Affected files:** `web/src/core/backup.js`
- **Root cause:** Date fields in `parseBackup()` were validated with `/^\d{4}-\d\d-\d\d$/` only, accepting impossible calendar dates like `2026-02-29` and `2026-04-31` in `events`, `sets`, `liftQueue`, and date-bearing preferences.

##### `ISS-11` — Lift CSV export can exceed `parseImportCsv()`'s 5 MB import limit
- **Affected files:** `web/src/core/csv.js`, `web/src/views/settings.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** `exportLiftCsv()` emitted an unbounded single string, whereas `parseCsv()` rejects payloads exceeding `MAX_CSV_BYTES` (5 MB UTF-8), preventing large exported histories from being re-imported.

##### `ISS-12` — Duplicate CSV headers silently overwrite earlier columns
- **Affected files:** `web/src/core/csv.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** `parseImportCsv()` mapped normalized header names into a single `values` object without detecting duplicate recognized headers (e.g. `Weight,Weight` or `Reps,reps`), silently discarding earlier column values.

##### `ISS-14` — Late `indexedDB.open()` leaks unmanaged connection
- **Affected files:** `web/src/core/db.js`
- **Root cause:** When `indexedDB.open()` timed out after 4 seconds, `request.onsuccess` was left pointing at the normal resolver instead of closing any late-arriving `IDBDatabase`, leaking an open connection without an `onversionchange` handler.

##### `ISS-15` — Line endings change release bundle hashes
- **Affected files:** `tools/build_web.py`, `tools/motion_assets.py`, `.gitattributes`
- **Root cause:** `shutil.copyfile()` copied `assets/icons/logo.svg`, `web/manifest.json`, `assets/audio/manifest.json`, and `assets/motion/LICENSES.txt` verbatim into `dist/`, causing Windows CRLF checkouts to produce different SHA-256 OTA bundle hashes than Unix LF checkouts.

##### `ISS-19` — Custom stretch move `cue` disappears in Video view & `How to` help is unreachable
- **Affected files:** `web/src/views/today.js`, `web/src/ui/sheets.js`
- **Root cause:** `todayView()` only rendered `.cueArea` and the `How to` help link when `DATA.exercises[move.id]` existed. Custom stretch moves lost their coaching cue when switching to Video view and could never open `sheetActions.help()`.

##### `ISS-20` — Saving a custom routine deleted in another tab fails silently
- **Affected files:** `web/src/views/stretch.js`, `web/src/shell.js`
- **Root cause:** `persist()` threw an `AbortError` when the edited routine had been deleted in another tab, and `shell.js` ignored all `AbortError` exceptions, leaving the edit sheet stuck open without any toast or refresh.

##### `ISS-21` — Untranslated English error toasts in `zh-Hant` mode
- **Affected files:** `web/src/core/backup.js`, `web/src/core/lift-tools.js`, `web/src/core/db.js`, `web/src/core/csv.js`, `web/src/core/store.js`, `web/src/shell.js`, `web/src/ui/auto-session.js`, `web/src/views/settings.js`, `web/src/views/lift/index.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** Core validation/storage errors threw raw English strings without `t()` or `zh-Hant.json` entries, and `shell.js` toasted `err.message` without passing it through `t()`.

##### `ISS-22` — Lift & CSV accept weights `> 10000 kg`, then Warmup Ramp & Plates throw `RangeError`
- **Affected files:** `web/src/views/lift/track.js`, `web/src/core/csv.js`, `web/src/core/backup.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** `strengthFields()`, `plates()`, `ramp()`, and `parseImportCsv()` did not enforce the `10000 kg` upper bound enforced by `solvePlates()`, allowing oversized loads that subsequently threw unhandled `RangeError`s.

##### `ISS-23` — Bright-mode `--teal` and `--action` fail WCAG AA 4.5:1 contrast
- **Affected files:** `web/styles.css`
- **Root cause:** Bright-mode `--teal` (`#0D8A72`, ~4.30:1 on white / ~3.98:1 on `#F4F6F9`) and `--action` (`#087966`) fell below WCAG AA 4.5:1 small-text contrast on light surfaces and soft tinted backgrounds.
