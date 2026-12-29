import { DATA } from "../core/data.js";
import { SUPPORTED_LANGS, t } from "../core/i18n.js";
import { formatShortDate } from "../core/lift-tools.js";
import { localState, validSafetyAck } from "../core/model.js";

const schemas = ["goodstretch.backup.v3", "stretchguy.backup.v3"];
const eventKinds = ["move", "session", "habit", "assess", "set", "delete", "metric"];
const setFields = ["weightKg", "reps", "distance", "seconds", "calories"];

const text = value => typeof value === "string" && value.trim();
const day = value => text(value) && value.length === 10 && formatShortDate(value);
const stamp = value => Number.isFinite(value) ||
  text(value) && formatShortDate(value) && Number.isFinite(Date.parse(value));
const object = value => value && typeof value === "object" && !Array.isArray(value);
const names = list => Array.isArray(list) && list.every(text);
const step = value => value == null || Number.isFinite(value) && value > 0;
const rest = value => Number.isInteger(value) && value >= 0 && value <= 3600;

function validMap(map, validate) {
  return object(map) && Object.entries(map).every(([key,value]) => validate(value,key));
}

function validRows(list, validate, {key = row => row.id, seen = new Set()} = {}) {
  return Array.isArray(list) && list.every(row => {
    if (!object(row)) return false;
    if ("id" in row && !text(row.id)) return false;
    if ("date" in row && !day(row.date)) return false;
    if (row.ts != null && !stamp(row.ts)) return false;
    if (!validate(row)) return false;

    const id = key(row);
    if (!text(id) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

function validAssessment(entry, requireId = true) {
  if (!object(entry) || !day(entry.date)) return false;
  if ((requireId || entry.id != null) && !text(entry.id)) return false;
  if (entry.ts != null && !stamp(entry.ts)) return false;
  const flags = entry.redFlags;
  return flags == null || typeof flags === "boolean" || names(flags);
}

function validPreferences(s) {
  if (s.safetyAck != null && !validSafetyAck(s.safetyAck)) return false;
  if (!["standard", "flexion", "extension"].includes(s.sensitivity)) return false;
  if (!["auto", "light", "dark"].includes(s.theme)) return false;
  if (s.lang != null && !SUPPORTED_LANGS.includes(s.lang)) return false;
  if (s.skiDate != null && s.skiDate !== "" && !day(s.skiDate)) return false;
  const packs = s.sportPacks;
  return object(packs) && typeof packs.ski === "boolean" && typeof packs.racket === "boolean";
}

function validProgress(s) {
  const completed = value => typeof value === "boolean" || ["gentle","standard"].includes(value) ||
    object(value) && day(value.date);
  for (const key of ["checkedMoves", "postureChecked", "checkedHabits"]) {
    if (s[key] !== undefined && !validMap(s[key], names)) return false;
  }
  if (!validRows(s.assessments, validAssessment)) return false;
  if (!validMap(s.positions, n => Number.isSafeInteger(n) && n >= 0)) return false;
  if (s.safetyReport != null && !validAssessment(s.safetyReport, false)) return false;
  if (!validMap(s.completedDays, completed)) return false;
  if (s.legacyCompleted !== undefined && !validMap(s.legacyCompleted, completed)) return false;
  if (!Number.isInteger(s.currentDay) || s.currentDay < 1 || s.currentDay > 30) return false;
  return DATA.skiProgram.phases.some(phase => phase.id === s.skiPhase);
}

function validDraft(value, key) {
  if (key.startsWith("ex:")) return Array.isArray(value) && value.every(object);
  return validMap(value, field => field == null || typeof field !== "object");
}

function validClock(clock) {
  if (clock == null) return true;
  if (!formatShortDate(clock.date) || clock.date.length !== 10) return false;
  return Number.isFinite(clock.start) && (clock.end == null || Number.isFinite(clock.end));
}

function validWorkout(s) {
  if (!validMap(s.drafts, validDraft) || !validClock(s.workoutClock)) return false;
  if (s.barKg != null && (!Number.isFinite(s.barKg) || s.barKg < 0 || s.barKg > 10000)) return false;
  if (s.warmupRest != null && !rest(s.warmupRest)) return false;
  if (!step(s.weightStep) || !names(s.workout)) return false;

  const pairs = (list, date) => day(date) && Array.isArray(list) &&
    list.every(pair => names(pair) && pair.length === 2);
  for (const key of ["supersets", "liftGroups"]) {
    if (s[key] !== undefined && !validMap(s[key], pairs)) return false;
  }
  if (s.liftQueue !== undefined && !validMap(s.liftQueue, (list,date) => day(date) && names(list))) return false;

  const routine = row => text(row.name) && names(row.names);
  if (s.routines !== undefined && !validRows(s.routines, routine, {key: row => row.id ?? row.name})) return false;
  const exercise = row => text(row.exercise) && step(row.increment) && rest(row.rest) &&
    typeof row.timed === "boolean" && names(row.tags);
  return validRows(s.custom, exercise, {key: row => row.id ?? row.exercise});
}

function validSet(row) {
  if (!day(row.date) || !text(row.exercise)) return false;
  if (row.tags != null && !names(row.tags)) return false;
  if (row.replaces != null && !text(row.replaces)) return false;
  if (row.replacementId != null && !text(row.replacementId)) return false;
  return setFields.every(key => row[key] == null || Number.isFinite(row[key]) && row[key] >= 0);
}

function validEvent(row) {
  if (!day(row.date) || !text(row.ref) || !eventKinds.includes(row.k)) return false;
  const meta = row.meta;
  if (meta != null && !object(meta)) return false;
  if (meta?.replacementId != null && !text(meta.replacementId)) return false;
  if (row.k === "assess") return validAssessment(meta);
  if (row.k !== "metric") return true;
  if (row.src !== "body" || !Number.isFinite(meta?.value)) return false;
  if (row.ref === "bodyfat") return meta.unit === "%" && meta.value >= 0 && meta.value <= 100;
  return row.ref === "bodyweight" && meta.unit === "kg" && meta.value > 0;
}

export function validateBackup(data) {
  const invalid = () => { throw Error(t("Invalid GoodStretch backup")); };
  if (!schemas.includes(data?.schema)) invalid();
  const snapshot = localState(data.state);
  if (!object(snapshot) || !validPreferences(snapshot)) invalid();
  if (!validProgress(snapshot) || !validWorkout(snapshot)) invalid();

  // Sets and events share an ID namespace. Other collections each own their IDs.
  const seen = new Set();
  if (!validRows(snapshot.sets, validSet, {seen})) invalid();
  if (!validRows(snapshot.events, validEvent, {seen})) invalid();
  return snapshot;
}
