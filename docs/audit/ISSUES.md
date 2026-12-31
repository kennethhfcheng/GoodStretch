# GoodStretch issue register

The original audit covered 25 issues across four revisions. The table separates those revisions from later fixes. This branch (`main`) received all applicable Round 1, Round 2, and Round 3 fixes and verification described in [FIXES.md](FIXES.md).

| Code | Audited branch | Original revision | Applicable issues | Later audit fixes |
|---|---|---|---:|---|
| M | `main` | `8b9b6d8` | 19 | `3652b05` |
| L | `local/studio-coaches-apk` | `49523e0` with local Fun and E02 edits | 21 | Studio working tree |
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
| ISS-16 | L | `dist/`, `outputs/GoodStretch.apk`, `outputs/GoodStretch-fun.apk` | Compare packaged files with a clean render and the current E02 sources. | Installed packages can show outdated code or movements. |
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
| ISS-25 | L | `core/i18n.js`, `tools/build_web.py` | Boot Fun or change its language. | The standard app title replaces the Fun title. |
