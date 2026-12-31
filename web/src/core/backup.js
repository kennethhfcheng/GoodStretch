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
const plain = v => v !== null && typeof v === "object" && !Array.isArray(v);
const text = v => typeof v === "string" && !!v.trim();
const names = v => Array.isArray(v) && v.every(text);
const day = v => typeof v === "string" && DATE_RE.test(v) && Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0,10) === v;
const dated = v => plain(v) && day(v.date);
const datedMap = v => plain(v) && Object.keys(v).every(day);

export const validRoutine = r => plain(r) && text(r.name) && names(r.names) &&
  (r.id === undefined || text(r.id) && !FORBIDDEN_KEYS.has(r.id));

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

function validatePrefs(p) {
  const valid = {
    barKg:n => Number.isFinite(n) && n >= 0 && n <= 10000,
    currentDay:n => Number.isInteger(n) && n >= 1 && n <= 30,
    weightStep:n => Number.isFinite(n) && n > 0 && n <= 1000,
    warmupRest:n => Number.isInteger(n) && n >= 0 && n <= 3600,
    sportPacks:v => plain(v) && Object.values(v).every(x => typeof x === "boolean"),
    routines:v => Array.isArray(v) && v.every(validRoutine) &&
      new Set(v.filter(r=>r.id).map(r=>r.id)).size === v.filter(r=>r.id).length,
    custom:v => Array.isArray(v) && v.every(x => plain(x) && text(x.exercise) && text(x.category) &&
      (x.tags === undefined || names(x.tags))),
    liftQueue:v => datedMap(v) && Object.values(v).every(names),
    lastDate:day, lastWelcomeDate:day, skiDate:v => v === "" || v == null || day(v),
    limitDecision:v => v == null || dated(v), safetyReport:v => v == null || dated(v),
    checkInDecision:v => v == null || dated(v) || datedMap(v),
    assessments:v => Array.isArray(v) ? v.every(dated) : datedMap(v)
  };
  for (const [key,check] of Object.entries(valid))
    if (p[key] !== undefined && !check(p[key])) throw Error("Backup contains invalid preferences");
}

function checkSize(raw) {
  if (raw.length > MAX_BACKUP_BYTES || new TextEncoder().encode(raw).byteLength > MAX_BACKUP_BYTES)
    throw Error("Backup file is too large (max 5 MB)");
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
  const raw = JSON.stringify(buildBackup(currentState, appVersion));
  checkSize(raw);
  return raw;
}

export function backupFilename(day = localDay()) {
  const safeDay = DATE_RE.test(String(day || "")) ? day : "export";
  return `goodstretch-backup-${safeDay}.json`;
}

export function parseBackup(raw, fallbackDate = localDay()) {
  if (typeof raw !== "string" || !raw.trim()) throw Error("Backup data is empty");
  checkSize(raw);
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

  validatePrefs(incoming);
  // Deletion records reference a single ID across both stores.
  const events = [], sets = [], seen = new Set();
  function checkId(id) {
    if (seen.has(id)) throw Error("Backup contains duplicate record IDs");
    seen.add(id);
  }
  for (const ev of incoming.events) {
    if (!plain(ev) || !text(ev.id) || !text(ev.k) || !day(ev.date) ||
        ev.meta !== undefined && !plain(ev.meta) ||
        ev.meta?.date !== undefined && !day(ev.meta.date) ||
        ev.k === "metric" && (!plain(ev.meta) || !Number.isFinite(ev.meta.value) ||
          ev.src === "body" && (typeof ev.meta.unit !== "string" || !ev.meta.unit.trim() ||
            (ev.ref === "bodyfat" ? ev.meta.value < 0 || ev.meta.value > 100 : ev.meta.value <= 0))))
      throw Error("Backup contains an invalid activity record");
    checkId(ev.id);
    events.push(ev);
  }
  for (const s of incoming.sets) {
    if (!validSet(s)) throw Error("Backup contains an invalid lift set");
    checkId(s.id);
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
  normalized.events = events;
  normalized.sets = sets;
  normalized.assessments = [];
  normalized.drafts = {};
  normalized.workout = [];
  normalized.positions = {};

  return {
    state: normalized,
    counts: { events: events.length, sets: sets.length }
  };
}
