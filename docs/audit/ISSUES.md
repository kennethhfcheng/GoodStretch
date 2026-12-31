# GoodStretch Audit Issues (`feat/community-2-4`)

Canonical issue ledger (`ISS-01`–`ISS-25`) audited for `feat/community-2-4`, noting branch applicability and severity. Issues marked **N/A on `feat/community-2-4`** were either already resolved by prior commits on `feat/community-2-4` or apply exclusively to `main`.

## Summary Table

| ID | Severity | Area | Status on `feat/community-2-4` | Summary |
|---|---|---|---|---|
| `ISS-01` | P1 | Storage | Applicable (Fixed) | Offline recovery (`db.js` `mergeHistory`) loses offline `custom` exercises & Lift `routines` |
| `ISS-02` | P1 | Storage | Applicable (Fixed) | Concurrent tabs overwrite saved Lift `routines` instead of merging via `editPref()` |
| `ISS-03` | P1 | Storage | Applicable (Fixed) | Timed-out IndexedDB write transaction can commit later without `tx.abort()` / aborted guard |
| `ISS-04` | P1 | Storage/State | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-05` | P1 | State/Safety | Applicable (Fixed) | Replay after 3/5 stiffness `caution` shorter routine ignores `lb-done` and advances `currentDay` twice |
| `ISS-06` | P1 | Validation/State | Applicable (Fixed) | Unvalidated backup prefs (`barKg`, `currentDay`, `weightStep`, `warmupRest`, `sportPacks`) crash `liftView()` on restore |
| `ISS-07` | P1 | UX/UI/State | Applicable (Fixed) | Re-rendering an open sheet traps `#toast` behind `<dialog>`, and Body Undo skips refresh on HISTORY/GRAPH |
| `ISS-08` | P1 | Validation | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-09` | P2 | Validation | Applicable (Fixed) | Impossible calendar dates (e.g. `2026-02-29`) accepted in JSON backups |
| `ISS-10` | P2 | Feature/State | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-11` | P2 | Feature | Applicable (Fixed) | Lift CSV export can exceed `parseImportCsv()`'s 5 MB (`MAX_CSV_BYTES`) round-trip import limit |
| `ISS-12` | P2 | Validation | Applicable (Fixed) | Duplicate normalized CSV headers silently overwrite earlier columns during import |
| `ISS-13` | P2 | Storage/State | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-14` | P2 | Storage | Applicable (Fixed) | Late `indexedDB.open()` after timeout leaks unmanaged `IDBDatabase` connection |
| `ISS-15` | P2 | Build | Applicable (Fixed) | CRLF vs LF line endings on packaged text assets change OTA/APK release bundle hashes |
| `ISS-16` | P2 | Feature/UI | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-17` | P2 | Feature/UI | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-18` | P2 | Feature/UI | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-19` | P2 | UX/UI/Feature | Applicable (Fixed) | Custom stretch move `cue` disappears in Video view and `How to` help sheet is unreachable |
| `ISS-20` | P2 | UX/UI/State | Applicable (Fixed) | Saving a custom stretch routine deleted in another tab fails silently (`AbortError` swallowed) |
| `ISS-21` | P2 | i18n | Applicable (Fixed) | Untranslated English error toasts shown in `zh-Hant` mode across core modules and shell |
| `ISS-22` | P2 | Feature/UX | Applicable (Fixed) | Lift & CSV accept weights `> 10000 kg`, then Warmup Ramp & Plate Calculator throw `RangeError` |
| `ISS-23` | P2 | A11y/UX | Applicable (Fixed) | Bright-mode `--teal` (`#0D8A72`) and `--action` (`#087966`) fail WCAG AA 4.5:1 small-text contrast |
| `ISS-24` | P2 | Platform/Other | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |
| `ISS-25` | P2 | Platform/Other | N/A on `feat/community-2-4` | Already addressed on `feat/community-2-4` / `main`-specific |

---

## Detailed Applicable Issues (`feat/community-2-4`)

### P1 Issues

#### `ISS-01` — Offline recovery loses `custom` exercises & Lift `routines`
- **Affected files:** `web/src/core/db.js`, `web/src/core/store.js`, `web/src/views/lift/routines.js`
- **Root cause:** `mergeHistory()` during IndexedDB recovery merged `stretchRoutines`, `exerciseNotes`, and `plateInventory`, but ignored `custom` exercises and Lift `routines` created or modified while running on `localStorage` fallback storage. Once recovery deleted `goodstretch_v4_fallback`, those offline edits were permanently lost.

#### `ISS-02` — Concurrent tabs overwrite saved Lift `routines`
- **Affected files:** `web/src/views/lift/routines.js`, `web/src/core/store.js`, `web/src/core/db.js`, `web/src/shell.js`
- **Root cause:** `routineActions.saveRoutine()` mutated `state.routines` directly and persisted the full array via `savePrefs("routines")`, clobbering routines saved in another tab. Additionally, `routines` and `custom` were absent from `sharedPrefs`, so other tabs were neither notified nor refreshed.

#### `ISS-03` — Timed-out IndexedDB write can commit later
- **Affected files:** `web/src/core/db.js`
- **Root cause:** `finished(tx)` rejected on a 4-second timeout without aborting the `IDBTransaction`, and `prior.onsuccess` had no aborted/settled guard. A slow IndexedDB transaction could reject to the caller and still execute `store.put(...)` and commit afterward.

#### `ISS-05` — Replay after 3/5 stiffness `caution` shorter routine ignores `lb-done` and advances `currentDay` twice
- **Affected files:** `web/src/core/session.js`, `web/src/views/today.js`
- **Root cause:** `activeSession()` unconditionally cleared `chosen` whenever `cards[0].caution` was true, forcing `practice.selection === "lb-done"` back to `id = "lb"` with `state.currentDay` and no `replayDay`. Completing Replay therefore advanced `currentDay` a second time.

#### `ISS-06` — Unvalidated backup prefs crash `liftView()` on restore
- **Affected files:** `web/src/core/backup.js`, `web/src/views/lift/log.js`
- **Root cause:** `parseBackup()` copied numeric and object preferences (`barKg`, `currentDay`, `weightStep`, `warmupRest`, `sportPacks`) without type or range validation. Restoring e.g. `barKg: -100` caused `platePreview()` to pass a negative bar weight into `solvePlates()`, throwing `RangeError` and crashing `liftView()`.

#### `ISS-07` — Re-rendering an open sheet traps `#toast` behind `<dialog>`, and Body Undo skips refresh on HISTORY/GRAPH
- **Affected files:** `web/src/ui/sheets.js`, `web/src/views/lift/body.js`
- **Root cause:** `sheet()` moved `#toast` back to `document.body` before replacing `dialog.innerHTML` and never re-attached it to `dialog` if it was still visible, trapping interactive Undo toasts behind the modal top layer. In `body.js`, the Undo callback checked `$("#bodyweight")`, which only exists on the `TRACK` tab, leaving `HISTORY` and `GRAPH` stale after Undo.

### P2 Issues

#### `ISS-09` — Impossible calendar dates accepted in backups
- **Affected files:** `web/src/core/backup.js`
- **Root cause:** Date fields in `parseBackup()` were validated with `/^\d{4}-\d\d-\d\d$/` only, accepting impossible calendar dates like `2026-02-29` and `2026-04-31` in `events`, `sets`, `liftQueue`, and date-bearing preferences.

#### `ISS-11` — Lift CSV export can exceed `parseImportCsv()`'s 5 MB import limit
- **Affected files:** `web/src/core/csv.js`, `web/src/views/settings.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** `exportLiftCsv()` emitted an unbounded single string, whereas `parseCsv()` rejects payloads exceeding `MAX_CSV_BYTES` (5 MB UTF-8), preventing large exported histories from being re-imported.

#### `ISS-12` — Duplicate CSV headers silently overwrite earlier columns
- **Affected files:** `web/src/core/csv.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** `parseImportCsv()` mapped normalized header names into a single `values` object without detecting duplicate recognized headers (e.g. `Weight,Weight` or `Reps,reps`), silently discarding earlier column values.

#### `ISS-14` — Late `indexedDB.open()` leaks unmanaged connection
- **Affected files:** `web/src/core/db.js`
- **Root cause:** When `indexedDB.open()` timed out after 4 seconds, `request.onsuccess` was left pointing at the normal resolver instead of closing any late-arriving `IDBDatabase`, leaking an open connection without an `onversionchange` handler.

#### `ISS-15` — Line endings change release bundle hashes
- **Affected files:** `tools/build_web.py`, `tools/motion_assets.py`, `.gitattributes`
- **Root cause:** `shutil.copyfile()` copied `assets/icons/logo.svg`, `web/manifest.json`, `assets/audio/manifest.json`, and `assets/motion/LICENSES.txt` verbatim into `dist/`, causing Windows CRLF checkouts to produce different SHA-256 OTA bundle hashes than Unix LF checkouts.

#### `ISS-19` — Custom stretch move `cue` disappears in Video view & `How to` help is unreachable
- **Affected files:** `web/src/views/today.js`, `web/src/ui/sheets.js`
- **Root cause:** `todayView()` only rendered `.cueArea` and the `How to` help link when `DATA.exercises[move.id]` existed. Custom stretch moves lost their coaching cue when switching to Video view and could never open `sheetActions.help()`.

#### `ISS-20` — Saving a custom routine deleted in another tab fails silently
- **Affected files:** `web/src/views/stretch.js`, `web/src/shell.js`
- **Root cause:** `persist()` threw an `AbortError` when the edited routine had been deleted in another tab, and `shell.js` ignored all `AbortError` exceptions, leaving the edit sheet stuck open without any toast or refresh.

#### `ISS-21` — Untranslated English error toasts in `zh-Hant` mode
- **Affected files:** `web/src/core/backup.js`, `web/src/core/lift-tools.js`, `web/src/core/db.js`, `web/src/core/csv.js`, `web/src/core/store.js`, `web/src/shell.js`, `web/src/ui/auto-session.js`, `web/src/views/settings.js`, `web/src/views/lift/index.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** Core validation/storage errors threw raw English strings without `t()` or `zh-Hant.json` entries, and `shell.js` toasted `err.message` without passing it through `t()`.

#### `ISS-22` — Lift & CSV accept weights `> 10000 kg`, then Warmup Ramp & Plates throw `RangeError`
- **Affected files:** `web/src/views/lift/track.js`, `web/src/core/csv.js`, `web/src/core/backup.js`, `web/data/locales/zh-Hant.json`
- **Root cause:** `strengthFields()`, `plates()`, `ramp()`, and `parseImportCsv()` did not enforce the `10000 kg` upper bound enforced by `solvePlates()`, allowing oversized loads that subsequently threw unhandled `RangeError`s.

#### `ISS-23` — Bright-mode `--teal` and `--action` fail WCAG AA 4.5:1 contrast
- **Affected files:** `web/styles.css`
- **Root cause:** Bright-mode `--teal` (`#0D8A72`, ~4.30:1 on white / ~3.98:1 on `#F4F6F9`) and `--action` (`#087966`) fell below WCAG AA 4.5:1 small-text contrast on light surfaces and soft tinted backgrounds.
