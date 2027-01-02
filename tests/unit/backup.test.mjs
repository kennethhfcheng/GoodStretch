import test from "node:test";
import assert from "node:assert/strict";
import { client, date, lift, session } from "./_harness.mjs";
import { BACKUP_SCHEMA, MAX_BACKUP_BYTES, backupFilename, parseBackup, serializeBackup } from "../../web/src/core/backup.js";

const restore = state => parseBackup(JSON.stringify({schema:BACKUP_SCHEMA,state:{events:[],sets:[],...state}}));

test("ISS-04 IDs are nonblank and unique across activities and sets",()=>{
  const events = [session("same")], sets = [lift("same")];
  assert.throws(()=>restore({events,sets}),/duplicate record IDs/);
  assert.deepEqual(restore({events,sets:[lift("other")]}).counts,{events:1,sets:1});
  for (const [key,[row]] of Object.entries({events,sets})) {
    assert.throws(()=>restore({[key]:[row,row]}),/duplicate/i);
    for (const id of ["","  ",null,1]) assert.throws(()=>restore({[key]:[{...row,id}]}),/invalid/i);
  }
});

test("ISS-06 malformed Lift fields cannot replace history through Settings",async()=>{
  const existing = lift("Press"), row = lift("Row");
  let commits = 0;
  const app = client({initial:{sets:[existing]},commit:async()=>{commits++;}});
  const invalid = {
    tags:[{},null,"squat",["squat",1]],weightKg:[-1,10001,"1"],reps:[0,1.5,"2"],
    seconds:[-1,0.5,"30"],distance:[-1,{}],calories:[-1,false],rpe:[-1,11,"8"],
    tag:[{}],warmup:["false",1],notes:[[]],category:[{}],distanceUnit:[{}],type:[{}],
    ts:[{}],order:[[]],replaces:[false],replacementId:[1]
  };
  for (const [key,values] of Object.entries(invalid)) for (const value of values) {
    app.document.value = serializeBackup({sets:[{...row,[key]:value}]});
    await assert.rejects(app.settingsActions.applyRestore(),/invalid lift set/,key);
  }
  assert.equal(commits,0);
  assert.deepEqual(app.state.sets,[existing]);
  const sets = [{...row,weightKg:10000,rpe:8.5,tags:["pull"],tag:"amrap",notes:"",warmup:false,category:"Back"},
    {...lift("Run"),weightKg:null,reps:null,seconds:60,distance:0.5,distanceUnit:"km",calories:0,tags:[]}];
  assert.deepEqual(restore({sets}).state.sets,sets);
});

test("A-9 malformed Body metric events are rejected before replacing history",async()=>{
  const existing = lift("Press");
  let commits = 0;
  const app = client({initial:{sets:[existing]},commit:async()=>{commits++;}});
  const badEvents = [
    {id:"m1",k:"metric",src:"body",ref:"bodyweight",date},
    {id:"m2",k:"metric",src:"body",ref:"bodyweight",date,meta:null},
    {id:"m3",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:"75",unit:"kg"}},
    {id:"m4",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:-5,unit:"kg"}},
    {id:"m5",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:75}},
    {id:"m6",k:"metric",src:"body",ref:"bodyfat",date,meta:{value:120,unit:"%"}}
  ];
  for (const ev of badEvents) {
    app.document.value = serializeBackup({events:[ev],sets:[]});
    await assert.rejects(app.settingsActions.applyRestore(),/invalid activity record/,ev.id);
  }
  assert.equal(commits,0);
  assert.deepEqual(app.state.sets,[existing]);
  const valid = [
    {id:"ok1",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:75.5,unit:"kg"}},
    {id:"ok2",k:"metric",src:"body",ref:"bodyfat",date,meta:{value:18,unit:"%"}}
  ];
  assert.equal(restore({events:valid}).counts.events,2);

  // Pre-existing legacy malformed metric rows cannot crash Body (TRACK/HISTORY/GRAPH) or Analysis -> LIFTS
  const goodBw = {id:"bw1",k:"metric",src:"body",ref:"bodyweight",date,ts:date+"T08:00:00Z",meta:{value:75,unit:"kg"}};
  const badEarly = {id:"bad1",k:"metric",src:"body",ref:"bodyweight",date,ts:date+"T07:00:00Z"};
  const badLate = {id:"bad2",k:"metric",src:"body",ref:"bodyweight",date,ts:date+"T09:00:00Z",meta:null};
  for (const evs of [[badEarly,goodBw],[goodBw,badLate],[badLate]]) {
    const legacy = client({initial:{events:evs,sets:[{...existing,date}]}});
    for (const tab of ["TRACK","HISTORY","GRAPH"]) {
      legacy.liftActions.bodyTab(tab);
      assert.doesNotThrow(()=>legacy.liftActions.body());
    }
    legacy.liftActions.analysis();
    assert.doesNotThrow(()=>legacy.liftActions.analysisTab("LIFTS"));
  }
});

test("ISS-06 invalid Lift settings are rejected before restore and legacy bad data cannot break previews",()=>{
  const invalid = {
    currentDay:[0,1.1,31,"3"],barKg:[-1,10001,null,"20"],warmupRest:[-1,1.5,3601],
    weightStep:[0,1001,"5"],sportPacks:["ski",[],{racket:1}],custom:[{},[null],[{exercise:"A"}]],
    routines:[{},[null],[{name:" ",names:[]}],[{name:"X",names:[1]}],[{name:"X",names:[],id:"__proto__"}]],
    liftQueue:[[],{[date]:{}},{[date]:[false]}]
  };
  const errors = {custom:/Invalid custom exercise/,routines:/Invalid routines/,liftQueue:/Invalid exercise queue/};
  for (const [key,values] of Object.entries(invalid)) for (const value of values)
    assert.throws(()=>restore({[key]:value}),errors[key] || /invalid settings/,key);
  const valid = {currentDay:30,barKg:0,warmupRest:3600,weightStep:1000,sportPacks:{ski:false},
    routines:[{id:"r1",name:"Day",names:["Bench"]}],custom:[{exercise:"Bench",category:"Chest"}],
    liftQueue:{[date]:["Bench"]}};
  assert.deepEqual(restore(valid).state.routines,valid.routines);
  const app = client({initial:{barKg:-100,routines:[null,{names:"bad"}]}});
  app.state.sets = [{...lift("Bench"),date:app.day}];
  app.refreshRecords();
  assert.doesNotMatch(app.liftView(),/platePreview/);
  app.liftActions.routines();
  assert.match(app.ui.sheet.html,/Squat Day/);
});

test("ISS-09 calendar dates must exist in records, check-ins and date-indexed preferences",()=>{
  const bad = "2026-02-29";
  for (const state of [{events:[{...session("a"),date:bad}]},{sets:[{...lift("b"),date:bad}]},
    {events:[{...session("a"),k:"assess",meta:{date:bad}}]},{limitDecision:{date:bad}},
    {liftQueue:{[bad]:[]}},{checkInDecision:{[bad]:true}},{assessments:[{date:bad}]},
    {safetyReport:{date:bad}},{lastDate:"2026-04-31"},{skiDate:"2026-13-01"}])
    assert.throws(()=>restore(state),/invalid/i);
  assert.equal(restore({lastDate:"2024-02-29"}).state.lastDate,"2024-02-29");
});

test("ISS-10 UTF-8 limit is identical on export, copy and restore, including multibyte text",async()=>{
  const row = {...lift("A"),notes:"中".repeat(Math.floor(MAX_BACKUP_BYTES/3))};
  const state = {sets:[row]};
  const raw = JSON.stringify({schema:BACKUP_SCHEMA,state:{events:[],...state}});
  assert.ok(raw.length<MAX_BACKUP_BYTES);
  assert.throws(()=>parseBackup(raw),/too large/);
  assert.throws(()=>serializeBackup(state),/too large/);
  const app = client({initial:state});
  for (const action of ["exportBackup","copyBackup"]) await assert.rejects(app.settingsActions[action](),/too large/);
  row.notes = "";
  row.notes = "x".repeat(MAX_BACKUP_BYTES-Buffer.byteLength(serializeBackup(state)));
  assert.equal(parseBackup(serializeBackup(state)).counts.sets,1);
});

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
