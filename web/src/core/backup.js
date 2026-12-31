import { localState, migrateV2, validSafetyAck } from "./model.js";
import { isWarmup, localDay } from "./rules.js";
import { plateSizes, setTags, validRpe } from "./lift-tools.js";
import { validMove } from "./stretch-builder.js";
import { t } from "./i18n.js";

export const BACKUP_SCHEMA = "goodstretch.backup.v1";
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;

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
  const safeDay = DATE_RE.test(String(day || "")) ? day : "export";
  return `goodstretch-backup-${safeDay}.json`;
}

export function parseBackup(raw, fallbackDate = localDay()) {
  if (typeof raw !== "string" || !raw.trim()) throw Error("Backup data is empty");
  if (raw.length > MAX_BACKUP_BYTES) throw Error("Backup file is too large (max 5 MB)");
  let parsed;
  try { parsed = JSON.parse(raw); }
  catch { throw Error("Invalid JSON backup"); }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || hasForbiddenKey(parsed))
    throw Error("Unsupported backup format");
  if (parsed.schema !== BACKUP_SCHEMA || !parsed.state || typeof parsed.state !== "object" || Array.isArray(parsed.state))
    throw Error("Not a GoodStretch backup file");

  const incoming = parsed.state;
  if (!Array.isArray(incoming.events) || !Array.isArray(incoming.sets))
    throw Error("Backup is missing workout records");

  const events = [];
  for (const ev of incoming.events) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev) || typeof ev.id !== "string" || typeof ev.k !== "string" || !DATE_RE.test(String(ev.date || "")))
      throw Error("Backup contains an invalid activity record");
    events.push(ev);
  }
  const sets = [];
  for (const s of incoming.sets) {
    if (!s || typeof s !== "object" || Array.isArray(s) || typeof s.id !== "string" || typeof s.exercise !== "string" || !DATE_RE.test(String(s.date || "")))
      throw Error("Backup contains an invalid lift set");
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
  const {stretchRoutines,exerciseNotes,plateInventory} = clean;
  const ids = new Set();
  if (!Array.isArray(stretchRoutines)) throw Error(t("Invalid routines"));
  clean.stretchRoutines = stretchRoutines.map(r=>{
    if (typeof r?.id!=="string" || !/^[\w-]{1,80}$/.test(r.id) || ids.has(r.id) || FORBIDDEN_KEYS.has(r.id) ||
        typeof r.name!=="string" || !r.name.trim() || r.name.length>80 ||
        !Array.isArray(r.moves) || !r.moves.length || !r.moves.every(validMove)) throw Error(t("Invalid routine"));
    ids.add(r.id);
    return {id:r.id,name:r.name.trim(),moves:r.moves.map(({id,hold,rest,sets})=>({id,hold,rest,sets}))};
  });
  const map = v => v && typeof v==="object" && !Array.isArray(v);
  if (!map(exerciseNotes) || Object.entries(exerciseNotes).some(([name,n])=>!name.trim() || typeof n!=="string" || n.length>500))
    throw Error(t("Invalid exercise notes"));
  if (plateInventory!==null && (!map(plateInventory) || Object.entries(plateInventory).some(([kg,n])=>
      !plateSizes.includes(+kg) || kg!==String(+kg) || !Number.isInteger(n) || n<0 || n>99)))
    throw Error(t("Invalid plate inventory"));
  const normalized = localState(clean);
  if (!["en", "zh-Hant"].includes(normalized.lang)) normalized.lang = "en";
  if (!validSafetyAck(normalized.safetyAck)) normalized.safetyAck = null;
  if (!Array.isArray(normalized.custom)) normalized.custom = [];
  normalized.events = events;
  normalized.sets = sets;
  normalized.assessments = [];
  normalized.drafts = {};
  normalized.workout = [];
  normalized.positions = {};
  normalized.lastDate = DATE_RE.test(String(normalized.lastDate || "")) ? normalized.lastDate : fallbackDate;

  return {
    state: normalized,
    counts: { events: events.length, sets: sets.length }
  };
}
