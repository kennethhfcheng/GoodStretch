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
  return JSON.stringify(buildBackup(currentState, appVersion));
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

  const plainObj = v => v !== null && typeof v === "object" && !Array.isArray(v);
  const seen = new Set(), events = [];
  for (const ev of incoming.events) {
    if (!plainObj(ev) || typeof ev.id !== "string" || !ev.id.trim() || seen.has(ev.id) || typeof ev.k !== "string" || !ev.k.trim() || !validDate(ev.date) ||
        ev.meta !== undefined && !plainObj(ev.meta) ||
        ev.meta?.date !== undefined && !validDate(ev.meta.date) ||
        ev.k === "metric" && (!plainObj(ev.meta) || !Number.isFinite(ev.meta.value) ||
          ev.src === "body" && (typeof ev.meta.unit !== "string" || !ev.meta.unit.trim() ||
            (ev.ref === "bodyfat" ? ev.meta.value < 0 || ev.meta.value > 100 : ev.meta.value <= 0))))
      throw Error(t("Backup contains an invalid activity record"));
    seen.add(ev.id);
    events.push(ev);
  }
  const sets = [];
  for (const s of incoming.sets) {
    if (!s || typeof s.id !== "string" || !s.id || seen.has(s.id) || typeof s.exercise !== "string" || !s.exercise.trim() ||
        !validDate(s.date) ||
        s.tags!==undefined && (!Array.isArray(s.tags) || s.tags.some(x=>typeof x!=="string")) ||
        [s.weightKg,s.distance,s.calories].some(n=>n!=null && (!Number.isFinite(n) || n<0)) ||
        s.weightKg!=null && s.weightKg>10000 ||
        [s.reps,s.seconds].some(n=>n!=null && (!Number.isSafeInteger(n) || n<0)))
      throw Error(t("Backup contains an invalid lift set"));
    seen.add(s.id);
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
  const map = v => v && typeof v==="object" && !Array.isArray(v);
  if (incoming.currentDay !== undefined && (!Number.isInteger(clean.currentDay) || clean.currentDay < 1 || clean.currentDay > 30))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.barKg !== undefined && (typeof clean.barKg !== "number" || !Number.isFinite(clean.barKg) || clean.barKg < 0 || clean.barKg > 10000))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.weightStep !== undefined && (typeof clean.weightStep !== "number" || !Number.isFinite(clean.weightStep) || clean.weightStep <= 0 || clean.weightStep > 1000))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.warmupRest !== undefined && (!Number.isInteger(clean.warmupRest) || clean.warmupRest < 0 || clean.warmupRest > 3600))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.sportPacks !== undefined && (!map(clean.sportPacks) || Object.values(clean.sportPacks).some(v => typeof v !== "boolean")))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.weightUnit !== undefined && !["kgs","lbs"].includes(clean.weightUnit))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.sensitivity !== undefined && !["standard","flexion","extension"].includes(clean.sensitivity))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.skiPhase !== undefined && !["phase1","phase2","apres"].includes(clean.skiPhase))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.gentleMode !== undefined && typeof clean.gentleMode !== "boolean" ||
      incoming.alarmClock !== undefined && typeof clean.alarmClock !== "boolean")
    throw Error(t("Backup contains invalid settings"));
  if (incoming.skiDate !== undefined && clean.skiDate !== "" && clean.skiDate !== null && !validDate(clean.skiDate))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.lastWelcomeDate !== undefined && clean.lastWelcomeDate !== "" && clean.lastWelcomeDate !== null && !validDate(clean.lastWelcomeDate))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.lastDate !== undefined && clean.lastDate !== "" && clean.lastDate !== null && !validDate(clean.lastDate))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.limitDecision !== undefined && clean.limitDecision !== null &&
      (!map(clean.limitDecision) || clean.limitDecision.date !== undefined && !validDate(clean.limitDecision.date)))
    throw Error(t("Backup contains invalid settings"));
  if (incoming.safetyReport !== undefined && clean.safetyReport !== null &&
      (!map(clean.safetyReport) || clean.safetyReport.date !== undefined && !validDate(clean.safetyReport.date)))
    throw Error(t("Backup contains invalid settings"));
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
  const names = a => Array.isArray(a) && a.every(n=>typeof n==="string" && n.trim());
  if (!Array.isArray(custom) || custom.some(x=>!map(x) || typeof x.exercise!=="string" || !x.exercise.trim() ||
      FORBIDDEN_KEYS.has(x.exercise.trim()) || x.tags!==undefined && (!Array.isArray(x.tags) || x.tags.some(t=>typeof t!=="string")) ||
      x.category!==undefined && typeof x.category!=="string" || x.timed!==undefined && typeof x.timed!=="boolean" ||
      [x.rest,x.increment].some(n=>n!=null && !Number.isFinite(n))))
    throw Error(t("Invalid custom exercise"));
  if (liftQueue!==undefined && (!map(liftQueue) || Object.entries(liftQueue).some(([k,a])=>!validDate(k) || !names(a))))
    throw Error(t("Invalid exercise queue"));
  if (routines!==undefined) {
    if (!Array.isArray(routines)) throw Error(t("Invalid routines"));
    const routineIds = new Set();
    for (const r of routines) {
      if (!map(r) || typeof r.name!=="string" || !r.name.trim() || !names(r.names))
        throw Error(t("Invalid routines"));
      if (r.id !== undefined) {
        if (typeof r.id !== "string" || !r.id.trim() || FORBIDDEN_KEYS.has(r.id.trim()) || routineIds.has(r.id))
          throw Error(t("Invalid routines"));
        routineIds.add(r.id);
      }
    }
  }
  if (!map(exerciseNotes) || Object.entries(exerciseNotes).some(([name,n])=>!name.trim() || typeof n!=="string" || n.length>500))
    throw Error(t("Invalid exercise notes"));
  if (plateInventory!==null && (!map(plateInventory) || Object.entries(plateInventory).some(([kg,n])=>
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
