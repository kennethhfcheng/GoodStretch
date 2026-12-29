import test from "node:test";
import assert from "node:assert/strict";
import { alertEvent, client, date, lift, memoryIDB, recoveryStorage, session, tabs } from "./_harness.mjs";
import * as rules from "../../web/src/core/rules.js";
import * as store from "../../web/src/core/store.js";

test("v2 migration keeps preferences, dated logs and undated program marks without mutating source", () => {
  const old = {theme:"dark",sensitivity:"flexion",assessments:[{date,id:"a"}],agentConfig:{obsolete:true},
    completedDays:{1:"gentle"},adviceList:[{headline:"Test"}],checkedHabits:{[date]:["h1"]},postureChecked:{[date]:["U01"]}};
  const before = structuredClone(old), v3 = store.migrateV2(old,date);
  assert.deepEqual(old,before);
  for (const key of Object.keys(old).filter(k => !["agentConfig","adviceList"].includes(k))) assert.deepEqual(v3[key],old[key]);
  assert.ok(!("agentConfig" in v3) && !("adviceList" in v3));
  assert.deepEqual(v3.events.map(e => e.k),["assess","habit","move"]);
});

test("Database upgrades remove obsolete preferences and preserve local history",async()=>{
  const indexedDB=memoryIDB({...store.migrateV2(),agentConfig:{token:"obsolete"},adviceList:[],outbox:["1"]});
  indexedDB.stores.set("outbox",new Map());
  indexedDB.stores.get("sets").set("Bench",lift("Bench"));
  const db=await client({indexedDB,storage:recoveryStorage()}).openDatabase();
  assert.deepEqual((await db.read()).sets,[lift("Bench")]);
  assert.equal(indexedDB.stores.has("outbox"),false);
  assert.doesNotMatch(JSON.stringify(indexedDB.stores.get("kv").get("state")),/obsolete|adviceList|outbox/);
});

test("A4 degraded writes are marked, merged by ID once after recovery", async () => {
  const primary = store.migrateV2(), indexedDB = memoryIDB(primary);
  const values = new Map(), key = "goodstretch_v4_fallback";
  const storage = {getItem:k => values.get(k) || null,setItem:(k,v) => values.set(k,v),removeItem:k => values.delete(k)};
  const app = client({storage});
  const degraded = await app.openDatabase();
  assert.match(app.ui.warnings[0],/Degraded storage/);
  const set = lift("Bench"), event = session("squat");
  await degraded.commit({...primary,events:[event],sets:[set]});
  assert.equal(JSON.parse(values.get(key)).fallbackDirty,true);
  indexedDB.stores.get("sets").set(set.id,{...set,reps:8});
  const normal = await client({storage,indexedDB}).openDatabase();
  const recovered = await normal.read();
  assert.equal(recovered.sets.length,1);
  assert.equal(recovered.sets[0].reps,8);
  assert.equal(values.has(key),false);
  assert.deepEqual((await normal.read()).events,[event]);
  storage.setItem = () => { throw Error("Quota exceeded"); };
  await assert.rejects(degraded.commit(primary),/Quota exceeded/);
});

test("A1 failed set and log remain absent, then the next write succeeds", async () => {
  let failures = 1;
  const app = client({commit:async () => { if (failures--) throw Error("quota"); }});
  await assert.rejects(app.logSets([lift("Bench")]),/quota/);
  for (const key of ["sets","events"]) assert.deepEqual(app.state[key],[]);
  await app.logSets([lift("Tennis")]);
});

test("A4 a fallback write during the IDB merge is recovered before clearing storage", async () => {
  const initial = store.migrateV2(), first = session("squat"), second = session("bench");
  const storage = recoveryStorage(), key = "goodstretch_v4_fallback";
  storage.setItem(key,JSON.stringify({...initial,events:[first],fallbackDirty:true}));
  const indexedDB = memoryIDB(initial,(name,row) => {
    if (name === "events" && row.id === first.id)
      storage.setItem(key,JSON.stringify({...initial,events:[first,second],fallbackDirty:true}));
  });
  const remove = storage.removeItem;
  storage.removeItem = k => {
    if (k===key) assert.ok(indexedDB.stores.get("events").has(second.id));
    remove(k);
  };
  const db = await client({indexedDB,storage}).openDatabase();
  assert.deepEqual((await db.read()).events,[first,second]);
  assert.equal(storage.getItem(key),null);
  storage.setItem(key,JSON.stringify({...initial,events:[session("stale")],fallbackDirty:false}));
  assert.deepEqual((await db.read()).events,[first,second]);
});

test("Round 3 fallback safety report survives IDB recovery, restart and ambiguous same-day clears",async () => {
  const initial=store.migrateV2(), flagged={...alertEvent.meta,ts:date}, clear={date,ts:date+"T09:00:00Z",redFlags:[]};
  initial.safetyReport=clear;
  const storage=recoveryStorage(), key="goodstretch_v4_fallback";
  storage.setItem(key,JSON.stringify({...initial,safetyReport:flagged,fallbackDirty:true}));
  const env={indexedDB:memoryIDB(initial),storage};
  const db=await client(env).openDatabase();
  const recovered=await db.read();
  assert.deepEqual(recovered.safetyReport,flagged);
  assert.equal(storage.getItem(key),null);
  const saved=await (await client(env).openDatabase()).read();
  assert.match(client({initial:saved}).liftView(),/Safety alert/);
});

test("P0 concurrent replaceSet allows exactly one edit and one tombstone",async()=>{
  const old=lift("Back Squat"), writes=[];
  const app=client({initial:{sets:[old]},commit:async (_,change)=>writes.push(change)});
  const result=await Promise.allSettled([app.replaceSet(old,{reps:6}),app.replaceSet(old,{reps:7})]);
  assert.equal(result[0].status,"fulfilled");
  assert.equal(result[1].reason.name,"SetConflict");
  assert.equal(writes.length,1);
  assert.equal(app.live.byExercise.get(old.exercise)[0].reps,6);
  assert.equal(app.live.byDate.get(date).length,1);
  assert.equal(app.state.events.filter(e=>e.k==="delete").length,1);
  await app.replaceSet(app.live.sets[0],{reps:8});
  assert.equal(app.live.sets[0].reps,8);
});

test("V4A2 degraded storage seeds the prior restore generation and recovers fresh lower-generation flags",async()=>{
  for (const markerOnly of [false,true]) {
    const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
    const db=await client({storage,indexedDB}).openDatabase();
    const primary=client({initial:await db.read()});
    primary.useDb(db);
    await primary.replaceSnapshot({...primary.state,safetyReport:{date,redFlags:[]}});
    const fallback=await client({storage}).openDatabase();
    const seed=store.migrateV2();
    await fallback.commit(seed);
    assert.equal(seed.restoreGen,1);
    // A stale generation cannot contribute activity even if its restore ID matches.
    const old={...seed,restoreGen:0,fallbackDirty:true};
    storage.setItem("goodstretch_v4_fallback",JSON.stringify(old));
    const offline=client({initial:old});
    offline.useDb(fallback);
    await offline.logSets([lift("Offline")]);
    if (markerOnly) await offline.save({prefs:{safetyReport:alertEvent.meta}});
    else await offline.record([alertEvent]);
    await db.read();
    const recovered=await db.read();
    assert.equal(recovered.restoreGen,1);
    assert.deepEqual(recovered.sets,[]);
    assert.match(client({initial:recovered}).liftView(),/Safety alert/);
    await assert.rejects(primary.liftActions.addLift("Deadlift"),{name:"SafetyAlert"});
  }
});

test("V4A2 stale preferences and edits cannot cross a restore",async()=>{
  const {a,b,db}=await tabs();
  const snapshot=structuredClone(a.state);
  snapshot.restoreGen=900;
  snapshot.sets=[lift("Restored")];
  await a.replaceSnapshot(snapshot);
  const after=await db.read();
  assert.equal(after.restoreGen,1);
  await assert.rejects(b.logSets([lift("Stale")]),{name:"AbortError"});
  assert.deepEqual(await db.read(),after);
  assert.deepEqual(b.live.sets,after.sets);
  assert.equal(b.state.restoreGen,1);
  await b.replaceSnapshot(snapshot);
  assert.equal((await db.read()).restoreGen,2);
  await assert.rejects(a.savePrefs("theme"),{name:"AbortError"});
  assert.equal(a.state.restoreGen,2);
});

test("V4A4 edit time and ID resolve offline edits and legacy replacement tombstones in either order",()=>{
  const old=lift("Bench"), a={...old,id:"a"}, b={...old,id:"b",replaces:old.id};
  const edit=(s,ts)=>({id:"edit:"+s.id,k:"delete",ref:old.id,meta:{replacementId:s.id},ts});
  for (const reverse of [false,true]) for (const tie of [false,true]) {
    const sets=[old,a,b],events=[edit(a,date+"T10:00:00Z"),edit(b,date+(tie?"T11:00:00+01:00":"T09:00:00Z")),
      ...sets.map(s=>({k:"set",ref:s.id,id:"log:"+s.id}))];
    if (reverse) { sets.reverse(); events.reverse(); }
    const active=rules.activeRecords(events,sets);
    assert.deepEqual(active.sets,[tie?b:a]);
    assert.deepEqual(active.events.map(e=>e.ref),[tie?"b":"a"]);
  }
  assert.deepEqual(rules.activeRecords([], [old,{...a,replacementId:old.id},b]).sets,[b]);
});

test("A malformed safety marker blocks training in fallback storage",async()=>{
  const storage=recoveryStorage();
  storage.setItem("goodstretch_safety_v1","{");
  const db=await client({storage}).openDatabase();
  assert.equal((await db.read()).storageSafetyHold,true);
});
