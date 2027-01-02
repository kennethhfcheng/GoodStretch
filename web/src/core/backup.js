import { localState, migrateV2, validSafetyAck } from "./model.js";
import { activeRecords, isWarmup, localDay, planToday } from "./rules.js";
import { formatShortDate, plateSizes, setTags, validRpe } from "./lift-tools.js";
import { cleanMove } from "./stretch-builder.js";
import { t } from "./i18n.js";

export const BACKUP_SCHEMA = "goodstretch.backup.v1";
export const MAX_BACKUP_BYTES = 16 * 1024 * 1024;

export function checkBackupSize(raw, reserve = 0) {
  const limit = MAX_BACKUP_BYTES - reserve;
  if (raw.length>limit || new TextEncoder().encode(raw).length>limit)
    throw Object.assign(Error(reserve ? t("Import too large. Leave room for edits by importing fewer sets.") :
      t("Backup file is too large (max 16 MB). Try exporting Lift CSV.")),{name:"BackupSize"});
  return raw;
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DURABLE_PREF_KEYS = [
  "currentDay", "figure", "theme", "lang", "sensitivity", "gentleMode", "voiceGuidance", "voiceLang", "voiceGender", "zenMusic",
  "weightUnit", "weightStep", "barKg", "warmupRest", "alarmClock",
  "sportPacks", "skiDate", "skiPhase", "safetyAck", "safetyReport",
  "limitDecision", "lastDate", "lastWelcomeDate", "legacyCompleted",
  "completedDays", "custom", "routines", "body", "bodyUnit", "liftQueue",
  "stretchRoutines", "exerciseNotes", "plateInventory"
];
const DATE_RE = /^\d{4}-\d\d-\d\d$/;
const validDate = v => typeof v === "string" && DATE_RE.test(v) && !!formatShortDate(v);

const plain = v => v !== null && typeof v === "object" && !Array.isArray(v);
const text = v => typeof v === "string" && !!v.trim();
const names = v => Array.isArray(v) && v.every(text);
const dated = v => plain(v) && validDate(v.date);
const datedMap = v => plain(v) && Object.keys(v).every(validDate);

export const validRoutine = r => plain(r) && text(r.name) && names(r.names) &&
  (r.id === undefined || text(r.id) && !FORBIDDEN_KEYS.has(r.id.trim()));

const nonnegative = n => Number.isFinite(n) && n >= 0;
function validSet(s) {
  return dated(s) && text(s.id) && text(s.exercise) &&
    (s.tags === undefined || Array.isArray(s.tags) && s.tags.every(tag=>typeof tag==="string")) &&
    (s.weightKg == null || nonnegative(s.weightKg) && s.weightKg <= 10000) &&
    (s.reps == null || Number.isSafeInteger(s.reps) && s.reps > 0) &&
    (s.seconds == null || Number.isSafeInteger(s.seconds) && s.seconds >= 0) &&
    (s.distance == null || Number.isFinite(s.distance) && s.distance > 0) &&
    (s.calories == null || nonnegative(s.calories)) &&
    (s.rpe == null || nonnegative(s.rpe) && s.rpe <= 10) &&
    (s.warmup === undefined || typeof s.warmup === "boolean") &&
    [s.ts,s.order].every(v=>v == null || text(v) || Number.isFinite(v)) &&
    [s.replaces,s.replacementId].every(v=>v == null || text(v)) &&
    ["tag","notes","category","distanceUnit","type"].every(key=>s[key] === undefined || typeof s[key]==="string");
}

function hasForbiddenKey(value, depth = 0) {
  if (!value || typeof value !== "object") return false;
  if (depth > 12) return true;
  if (Array.isArray(value)) return value.some(item => hasForbiddenKey(item, depth + 1));
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key) || hasForbiddenKey(value[key], depth + 1)) return true;
  }
  return false;
}

export function buildBackup(currentState, appVersion = "5.0.0") {
  const payload = {};
  for (const key of DURABLE_PREF_KEYS) {
    if (currentState?.[key] !== undefined) payload[key] = currentState[key];
  }
  payload.events = Array.isArray(currentState?.events) ? currentState.events : [];
  payload.sets = Array.isArray(currentState?.sets) ? currentState.sets : [];
  return {
    schema: BACKUP_SCHEMA,
    exportedAt: new Date().toISOString(),
    appVersion: String(appVersion || "5.0.0"),
    state: payload
  };
}

export function serializeBackup(currentState, appVersion = "5.0.0") {
  return checkBackupSize(JSON.stringify(buildBackup(currentState, appVersion)));
}

export function backupFilename(day = localDay()) {
  const safeDay = validDate(String(day || "")) ? day : "export";
  return `goodstretch-backup-${safeDay}.json`;
}

export function parseBackup(raw, fallbackDate = localDay()) {
  if (typeof raw !== "string" || !raw.trim()) throw Error(t("Backup data is empty"));
  checkBackupSize(raw);
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw Error(t("Invalid JSON backup")); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || hasForbiddenKey(parsed))
    throw Error(t("Unsupported backup format"));
  if (parsed.schema !== BACKUP_SCHEMA || !parsed.state || typeof parsed.state !== "object" || Array.isArray(parsed.state))
    throw Error(t("Not a GoodStretch backup file"));

  const incoming = parsed.state;
  if (!Array.isArray(incoming.events) || !Array.isArray(incoming.sets))
    throw Error(t("Backup is missing workout records"));

  // Deletion records reference a single ID across both stores.
  const events = [], sets = [], seen = new Set();
  function checkId(id) {
    if (seen.has(id)) throw Error(t("Backup contains duplicate record IDs"));
    seen.add(id);
  }
  for (const ev of incoming.events) {
    if (!plain(ev) || !text(ev.id) || !text(ev.k) || !validDate(ev.date) ||
        ev.meta !== undefined && !plain(ev.meta) ||
        ev.meta?.date !== undefined && !validDate(ev.meta.date) ||
        ev.k === "metric" && (!plain(ev.meta) || !Number.isFinite(ev.meta.value) ||
          ev.src === "body" && (typeof ev.meta.unit !== "string" || !ev.meta.unit.trim() ||
            (ev.ref === "bodyfat" ? ev.meta.value < 0 || ev.meta.value > 100 : ev.meta.value <= 0))))
      throw Error(t("Backup contains an invalid activity record"));
    checkId(ev.id);
    events.push(ev);
  }
  for (const s of incoming.sets) {
    // Older Strong imports stored 0 for a distance that wasn't recorded.
    if (s?.distance === 0 && typeof s.id === "string" && s.id.startsWith("csv:") &&
        (s.reps > 0 || s.seconds > 0)) s.distance = null;
    if (!validSet(s)) throw Error(t("Backup contains an invalid lift set"));
    checkId(s.id);
    if (s.rpe != null && !validRpe(s.rpe) || s.tag != null &&
        (typeof s.tag!=="string" || !Object.hasOwn(setTags,s.tag) || isWarmup(s)))
      throw Error(t("Invalid set effort"));
    sets.push(s);
  }

  const base = migrateV2({}, fallbackDate);
  const clean = localState({ ...base });
  for (const key of DURABLE_PREF_KEYS) {
    if (incoming[key] !== undefined) clean[key] = incoming[key];
  }
  if (incoming.checkInDecision != null && !dated(incoming.checkInDecision) && !datedMap(incoming.checkInDecision) ||
      incoming.assessments !== undefined && !(Array.isArray(incoming.assessments) ?
        incoming.assessments.every(dated) : datedMap(incoming.assessments)))
    throw Error(t("Backup contains invalid preferences"));
  const settings = {
    currentDay:n => Number.isInteger(n) && n >= 1 && n <= 30,
    barKg:n => nonnegative(n) && n <= 10000,
    weightStep:n => Number.isFinite(n) && n > 0 && n <= 1000,
    warmupRest:n => Number.isInteger(n) && n >= 0 && n <= 3600,
    sportPacks:v => plain(v) && Object.values(v).every(x => typeof x === "boolean"),
    weightUnit:v => ["kgs","lbs"].includes(v),
    sensitivity:v => ["standard","flexion","extension"].includes(v),
    skiPhase:v => ["phase1","phase2","apres"].includes(v),
    gentleMode:v => typeof v === "boolean",
    alarmClock:v => typeof v === "boolean",
    skiDate:v => v === "" || v === null || validDate(v),
    lastWelcomeDate:validDate, lastDate:validDate,
    limitDecision:v => v === null || dated(v),
    safetyReport:v => v === null || dated(v)
  };
  for (const [key,valid] of Object.entries(settings)) {
    if (incoming[key] !== undefined && !valid(incoming[key])) throw Error(t("Backup contains invalid settings"));
  }
  const {stretchRoutines,exerciseNotes,plateInventory} = clean;
  const ids = new Set();
  if (!Array.isArray(stretchRoutines)) throw Error(t("Invalid routines"));
  clean.stretchRoutines = stretchRoutines.map(r=>{
    if (typeof r?.id!=="string" || !/^[\w-]{1,80}$/.test(r.id) || ids.has(r.id) || FORBIDDEN_KEYS.has(r.id) ||
        typeof r.name!=="string" || !r.name.trim() || r.name.length>80 ||
        r.useYoutubeInAuto!==undefined && typeof r.useYoutubeInAuto!=="boolean" ||
        !Array.isArray(r.moves) || !r.moves.length) throw Error(t("Invalid routine"));
    ids.add(r.id);
    const routine={id:r.id,name:r.name.trim(),moves:r.moves.map(m=>cleanMove(m))};
    if (r.useYoutubeInAuto!==undefined) routine.useYoutubeInAuto=r.useYoutubeInAuto;
    return routine;
  });
  const {custom,liftQueue,routines} = clean;
  if (!Array.isArray(custom) || custom.some(x=>!plain(x) || typeof x.exercise!=="string" || !x.exercise.trim() ||
      FORBIDDEN_KEYS.has(x.exercise.trim()) || x.tags!==undefined && !names(x.tags) ||
      !text(x.category) || x.timed!==undefined && typeof x.timed!=="boolean" ||
      [x.rest,x.increment].some(n=>n!=null && !Number.isFinite(n))))
    throw Error(t("Invalid custom exercise"));
  if (liftQueue!==undefined && (!plain(liftQueue) || Object.entries(liftQueue).some(([k,a])=>!validDate(k) || !names(a))))
    throw Error(t("Invalid exercise queue"));
  if (routines!==undefined) {
    if (!Array.isArray(routines)) throw Error(t("Invalid routines"));
    const routineIds = new Set();
    for (const r of routines) {
      if (!validRoutine(r) || routineIds.has(r.id)) throw Error(t("Invalid routines"));
      if (r.id !== undefined) routineIds.add(r.id);
    }
  }
  if (!plain(exerciseNotes) || Object.entries(exerciseNotes).some(([name,n])=>!name.trim() || typeof n!=="string" || n.length>500))
    throw Error(t("Invalid exercise notes"));
  if (plateInventory!==null && (!plain(plateInventory) || Object.entries(plateInventory).some(([kg,n])=>
      !plateSizes.includes(+kg) || kg!==String(+kg) || !Number.isInteger(n) || n<0 || n>99)))
    throw Error(t("Invalid plate inventory"));
  const normalized = localState(clean);
  if (!["en", "zh-Hant"].includes(normalized.lang)) normalized.lang = "en";
  if (!validSafetyAck(normalized.safetyAck)) normalized.safetyAck = null;
  normalized.events = events;
  normalized.sets = sets;
  normalized.assessments = [];
  normalized.drafts = {};
  normalized.workout = [];
  normalized.positions = {};
  normalized.lastDate = validDate(normalized.lastDate) ? normalized.lastDate : fallbackDate;
  planToday({...normalized,...activeRecords(events,sets),date:fallbackDate,latestAssessment:normalized.safetyReport});

  return {
    state: normalized,
    counts: { events: events.length, sets: sets.length }
  };
}
