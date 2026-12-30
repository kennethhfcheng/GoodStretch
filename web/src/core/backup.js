import { localState, migrateV2, validSafetyAck } from "./model.js";
import { localDay } from "./rules.js";

export const BACKUP_SCHEMA = "goodstretch.backup.v1";
export const MAX_BACKUP_BYTES = 5 * 1024 * 1024;

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const DURABLE_PREF_KEYS = [
  "currentDay", "figure", "theme", "lang", "sensitivity", "gentleMode", "voiceGuidance", "voiceLang", "voiceGender", "zenMusic",
  "weightUnit", "weightStep", "barKg", "warmupRest", "alarmClock",
  "sportPacks", "skiDate", "skiPhase", "safetyAck", "safetyReport",
  "limitDecision", "lastDate", "lastWelcomeDate", "legacyCompleted",
  "completedDays", "custom", "routines", "body", "bodyUnit", "liftQueue"
];
const DATE_RE = /^\d{4}-\d\d-\d\d$/;

function hasForbiddenKey(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 12) return false;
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
    sets.push(s);
  }

  const base = migrateV2({}, fallbackDate);
  const clean = localState({ ...base });
  for (const key of DURABLE_PREF_KEYS) {
    if (incoming[key] !== undefined) clean[key] = incoming[key];
  }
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
