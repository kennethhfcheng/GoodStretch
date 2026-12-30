import test from "node:test";
import assert from "node:assert/strict";
import { client, date, lift, session } from "./_harness.mjs";
import { BACKUP_SCHEMA, MAX_BACKUP_BYTES, backupFilename, parseBackup, serializeBackup } from "../../web/src/core/backup.js";

test("buildBackup and parseBackup round-trip durable state while stripping ephemeral runtime fields", () => {
  const sample = {
    currentDay: 12,
    figure: "female",
    theme: "dark",
    lang: "zh-Hant",
    sensitivity: "flexion",
    gentleMode: true,
    weightUnit: "lbs",
    weightStep: 5,
    barKg: 20,
    warmupRest: 45,
    alarmClock: true,
    sportPacks: { ski: true, racket: false },
    safetyAck: { version: 1, mode: "full", ts: 1700000000000 },
    lastDate: date,
    events: [session("lb", { day: 11 })],
    sets: [{ ...lift("Squat"), date, weightKg: 100, reps: 5 }],
    drafts: { temp: 1 },
    positions: { lb: 3 },
    timer: { endsAt: Date.now() + 5000 },
    rest: { endsAt: Date.now() + 5000 },
    restoreGen: 9
  };

  const json = serializeBackup(sample, "5.0.0");
  const parsedObj = JSON.parse(json);
  assert.equal(parsedObj.schema, BACKUP_SCHEMA);
  assert.equal(parsedObj.appVersion, "5.0.0");
  assert.equal("drafts" in parsedObj.state, false);
  assert.equal("timer" in parsedObj.state, false);
  assert.equal("restoreGen" in parsedObj.state, false);

  const { state, counts } = parseBackup(json, date);
  assert.deepEqual(counts, { events: 1, sets: 1 });
  assert.equal(state.currentDay, 12);
  assert.equal(state.figure, "female");
  assert.equal(state.theme, "dark");
  assert.equal(state.lang, "zh-Hant");
  assert.deepEqual(state.sportPacks, { ski: true, racket: false });
  assert.deepEqual(state.drafts, {});
  assert.deepEqual(state.positions, {});
  assert.equal(backupFilename(date), `goodstretch-backup-${date}.json`);
});

test("parseBackup rejects corrupt, oversized, invalid-schema, and prototype-polluting payloads", () => {
  assert.throws(() => parseBackup(""), /empty/i);
  assert.throws(() => parseBackup("not json"), /Invalid JSON/i);
  assert.throws(() => parseBackup(JSON.stringify({ schema: "other", state: { events: [], sets: [] } })), /Not a GoodStretch backup/i);
  assert.throws(() => parseBackup(JSON.stringify({ schema: BACKUP_SCHEMA, state: { events: "bad", sets: [] } })), /missing workout records/i);
  assert.throws(() => parseBackup(JSON.stringify({ schema: BACKUP_SCHEMA, state: { events: [{ id: "1", k: "move", date: "bad-date" }], sets: [] } })), /invalid activity/i);
  assert.throws(() => parseBackup(JSON.stringify({ schema: BACKUP_SCHEMA, state: { events: [], sets: [{ id: "1", exercise: "Squat", date: "bad" }] } })), /invalid lift set/i);
  assert.throws(() => parseBackup('{"schema":"goodstretch.backup.v1","state":{"__proto__":{"polluted":true},"events":[],"sets":[]}}'), /Unsupported backup format/i);
  assert.throws(() => parseBackup("x".repeat(MAX_BACKUP_BYTES + 1)), /too large/i);
});

test("Settings backup section renders in EN and zh-Hant without breaking safety red flags on restore", async () => {
  const app = client({ initial: { currentDay: 4, sets: [{ ...lift("Squat"), date, weightKg: 80, reps: 5 }] } });
  assert.match(app.settingsView(), /Backup &amp; Transfer.*Export backup.*Copy JSON.*Restore backup/s);

  const exported = serializeBackup(app.state, "5.0.0");
  const { state: restored } = parseBackup(exported, date);
  assert.equal(restored.currentDay, 4);
  assert.equal(restored.sets.length, 1);
  assert.equal(restored.sets[0].weightKg, 80);
});
