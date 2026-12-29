import test from "node:test";
import assert from "node:assert/strict";
import { alertEvent, assertTrainingBlocked, client, date, lift, memoryIDB, openTab, recoveryStorage, session, tabs } from "./_harness.mjs";
import { planToday } from "../../web/src/core/rules.js";
import * as rules from "../../web/src/core/rules.js";
import * as store from "../../web/src/core/store.js";

test("V4A1 stale lift, replacement and workout transactions read durable safety before any writes",async()=>{
  for (const markerOnly of [false,true]) {
    const cancelled=[], {a,b,db}=await tabs({native:{cancelTimer:(...args)=>cancelled.push(args)}});
    const old=lift("Bench");
    await b.logSets([old]);
    b.state.timer={gen:8}; b.state.rest={gen:9};
    if (markerOnly) await a.save({prefs:{safetyReport:alertEvent.meta}});
    else await a.record([alertEvent]);
    const before=await db.read();
    for (const run of [()=>b.replaceSet(old,{reps:8}),()=>b.logSets([lift("Curl")]),
      ()=>b.record([session("squat")]),()=>b.record([{...session("move"),k:"move"}])]) {
      await assert.rejects(run(),/Safety alert active/);
      const after=await db.read();
      for (const key of ["sets","events"]) assert.deepEqual(after[key],before[key]);
    }
    assert.match(b.liftView(),/Safety alert/);
    assert.deepEqual(cancelled,[["hold",8],["rest",9]]);
    assert.ok(b.ui.renders>0);
    assert.deepEqual(b.ui.warnings,[]);
    await b.record([{...alertEvent,id:"safe",meta:{id:"ok",date:rules.offsetDay(date,1),redFlags:[]}}]);
    await b.logSets([lift("Curl")]);
  }
});
test("V4A1 stale hold, rest and queue controls cannot train after another tab reports a flag",async()=>{
  for (const [action,...args] of [
    ["timer",30,{id:"timer"}],["extend"],["restTimer"],["adjust",30],
    ["addLift","Deadlift"],["template",1],["reorder",1],["superset","Romanian Deadlift"]
  ]) {
    const started=[],cancelled=[];
    const {a,b,db}=await tabs({native:{scheduleTimer:(...args)=>started.push(args),cancelTimer:kind=>cancelled.push(kind)}});
    await b.liftActions.template(0);
    b.liftActions.openExercise("Back Squat");
    const before=await db.read();
    if (action==="extend") b.state.timer={gen:1,endsAt:Date.now()+30000,meta:{purpose:"hold"}};
    if (action==="adjust") b.state.rest={gen:3,endsAt:Date.now()+30000};
    await a.record([alertEvent]);
    const renders=b.ui.renders;
    await assert.rejects((b.todayActions[action] || b.liftActions[action])(...args),{name:"SafetyAlert"});
    assert.deepEqual(started,[]);
    if (action==="adjust") assert.deepEqual(cancelled,["rest"]);
    const after=await db.read();
    for (const k of ["liftQueue","supersets","timerGen"]) assert.deepEqual(after[k],before[k]);
    assert.ok(!after.timer && !after.rest);
    assert.ok(b.ui.renders>renders);
    assert.match(b.liftView(),/Safety alert/);
    assert.match(b.todayView(),/Safety alert/);
  }
});

test("P0-A1 unavailable IDB without a marker holds training, healthy empty IDB allows Day 1",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  indexedDB.stores.get("kv").clear();
  const healthy=client({storage,indexedDB});
  await healthy.loadStore();
  assert.equal(healthy.state.currentDay,1);
  assert.notEqual(planToday(healthy.context())[0].id,"safety");
  assert.equal(storage.getItem("goodstretch_safety_v1"),null);
  const {app,db}=await openTab({storage});
  assert.equal(planToday(app.context())[0].storageHold,true);
  await assertTrainingBlocked(app);
  await app.savePrefs("theme");
  assert.equal((await db.read()).storageSafetyHold,true);
  await assertTrainingBlocked(app);
  await app.record([{...alertEvent,meta:{id:"clear",date,redFlags:[]}}]);
  await app.logSets([lift("Squat")]);
});
test("P0-A2 a stale degraded theme edit cannot undo primary weakness after recovery",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const {app:offline,db:disk}=await openTab({storage});
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date,ts:100,redFlags:[]}}]);
  const {app:primary,db}=await openTab({storage,indexedDB});
  assert.equal(storage.getItem("goodstretch_v4_fallback"),null);
  await primary.record([{...alertEvent,meta:{...alertEvent.meta,ts:200}}]);
  offline.state.theme="dark";
  await offline.savePrefs("theme");
  assert.deepEqual((await disk.read()).safetyReport.redFlags,["weakness"]);
  await assertTrainingBlocked(offline);
  await assertTrainingBlocked((await openTab({storage})).app);
  assert.deepEqual((await db.read()).sets,[]);
  await assertTrainingBlocked(primary);
});
test("P0-A3 empty IDB with a surviving flag skips first-run migration and guards writes",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const {app}=await openTab({storage,indexedDB});
  await app.record([alertEvent]);
  for (const rows of indexedDB.stores.values()) rows.clear();
  const {app:reloaded}=await openTab({storage,indexedDB});
  assert.deepEqual(reloaded.context().latestAssessment.redFlags,["weakness"]);
  await assertTrainingBlocked(reloaded);
  assert.equal(indexedDB.stores.get("sets").size,0);
});
test("P0-A quota failure invalidates both clear markers and holds even an existing degraded snapshot",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const primary=client({storage,indexedDB});
  await primary.loadStore();
  const {app:offline,db:disk}=await openTab({storage});
  const key="goodstretch_safety_v1", legacy="goodstretch.safety.v1";
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date,ts:100,redFlags:[]}}]);
  assert.deepEqual(JSON.parse(storage.getItem(key)).latestSafety.redFlags,[]);
  storage.setItem(legacy,storage.getItem(key));
  const write=storage.setItem, attempts=[];
  storage.setItem=(k,v)=>{
    attempts.push([k,JSON.parse(v)]);
    throw new DOMException("Storage full","QuotaExceededError");
  };
  await primary.record([{...alertEvent,meta:{...alertEvent.meta,ts:200}}]);
  assert.equal(storage.getItem(key),null);
  assert.equal(storage.getItem(legacy),null);
  assert.equal(attempts.length,2);
  assert.ok(attempts.every(([k,m])=>k===key && m.initialized && planToday({date,latestAssessment:m.latestSafety})[0].id==="safety"));
  assert.ok(primary.ui.warnings.includes("Safety metadata unavailable · Free browser storage"));
  storage.setItem=write;
  assert.ok(storage.getItem("goodstretch_v4_fallback"));
  assert.equal((await disk.read()).storageSafetyHold,true);
  await assert.rejects(offline.logSets([lift("Stale")]),{name:"SafetyAlert"});
  await assertTrainingBlocked((await openTab({storage})).app);
  storage.setItem(key,JSON.stringify({initialized:false,latestSafety:alertEvent.meta}));
  assert.equal((await disk.read()).storageSafetyHold,true);
  storage.removeItem(key);
  const {app:recovered,db}=await openTab({storage,indexedDB});
  assert.deepEqual(recovered.context().latestAssessment.redFlags,["weakness"]);
  assert.deepEqual((await db.read()).sets,[]);
  await assertTrainingBlocked(recovered);
});
test("P0-A a compact flag can use the space freed by invalidating both old markers",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const {app:primary}=await openTab({storage,indexedDB});
  const key="goodstretch_safety_v1", legacy="goodstretch.safety.v1", write=storage.setItem;
  await primary.record([{...alertEvent,id:"clear",meta:{id:"clear",date,ts:100,redFlags:[]}}]);
  write(legacy,storage.getItem(key));
  const limit=storage.getItem(key).length;
  storage.setItem=(k,v)=>{
    if (storage.getItem(key) || storage.getItem(legacy) || v.length>limit)
      throw new DOMException("Storage full","QuotaExceededError");
    write(k,v);
  };
  await primary.record([{...alertEvent,meta:{...alertEvent.meta,ts:200}}]);
  const marker=JSON.parse(storage.getItem(key));
  assert.equal(marker.initialized,true);
  assert.equal(marker.latestSafety.ts,200);
  assert.equal(storage.getItem(legacy),null);
  await assertTrainingBlocked((await openTab({storage})).app);
});
test("P0-A a failed timer write rejects and cancels the scheduled native generation",async()=>{
  for (const name of ["timer","rest"]) {
    const calls=[], kind=name==="timer" ? "hold" : "rest";
    const failure=new DOMException("Storage full","QuotaExceededError");
    const app=client({native:{
      scheduleTimer:(slot,gen)=>calls.push(["start",slot,gen]),
      cancelTimer:(slot,gen)=>calls.push(["cancel",slot,gen])
    },commit:async (_,changes)=>{
      if (changes.training && changes.prefs?.[name]) throw failure;
    }});
    await assert.rejects(name==="timer" ? app.todayActions.timer(30,{id:"timer"}) : app.startTimer(name,30),e=>e===failure);
    assert.deepEqual(calls,[["start",kind,1],["cancel",kind,1]]);
    assert.equal(app.state[name],null);
    await app.savePrefs("theme");
  }
});
test("P0-B ordinary fallback from a superseded restore contributes only its newer safety report",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const {app:primary,db}=await openTab({storage,indexedDB});
  await primary.replaceSnapshot({...store.migrateV2(),sets:[lift("A")]});
  const {app:offline}=await openTab({storage});
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date,ts:100,redFlags:[]}}]);
  await offline.logSets([lift("PreB")]);
  const key="goodstretch_v4_fallback", pending=JSON.parse(storage.getItem(key));
  assert.equal(pending.restoreGen,1);
  assert.equal(pending.restoreId,primary.state.restoreId);
  assert.equal(pending.replacedGen,undefined);
  await primary.replaceSnapshot({...store.migrateV2(),sets:[lift("Final")]});
  assert.equal(primary.state.restoreGen,2);
  assert.notEqual(primary.state.restoreId,pending.restoreId);
  await offline.record([{...alertEvent,meta:{...alertEvent.meta,ts:200}}]);
  // Make the fallback the only source of the newer assessment during recovery.
  storage.removeItem("goodstretch_safety_v1");
  const {app:recovered}=await openTab({storage,indexedDB});
  assert.deepEqual(recovered.live.sets,[lift("Final")]);
  for (const saved of [recovered.state,await db.read()]) {
    assert.equal(saved.restoreId,primary.state.restoreId);
    assert.equal(saved.restoreGen,2);
    assert.deepEqual(saved.sets,[lift("Final")]);
    assert.deepEqual(saved.events,[]);
    assert.deepEqual(saved.safetyReport.redFlags,["weakness"]);
  }
  assert.equal(storage.getItem(key),null);
  await assertTrainingBlocked(recovered);
});
test("P0-B ordinary recovery at the current generation requires the same restore ID",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const {app:primary,db}=await openTab({storage,indexedDB});
  await primary.replaceSnapshot({...store.migrateV2(),sets:[lift("A")]});
  const {app:offline}=await openTab({storage});
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date,ts:100,redFlags:[]}}]);
  await offline.logSets([lift("Offline")]);
  const key="goodstretch_v4_fallback", pending=JSON.parse(storage.getItem(key));
  for (const restoreId of ["another-restore",undefined]) {
    storage.setItem(key,JSON.stringify({...pending,restoreId}));
    const saved=await db.read();
    assert.deepEqual(saved.sets,[lift("A")]);
  }
  storage.setItem(key,JSON.stringify(pending));
  const saved=await db.read();
  assert.deepEqual(saved.sets,[lift("A"),lift("Offline")]);
});
test("P0-B competing equal-generation restores keep only the winner and preserve newer safety",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const keys=[], locks={request(key,run){keys.push(key);return run();}};
  const {app:primary,db}=await openTab({storage,indexedDB,locks});
  const {app:offline}=await openTab({storage,locks});
  const replacement=name=>({...store.migrateV2(),sets:[lift(name)],events:[session("event-"+name)]});
  keys.length=0;
  await offline.replaceSnapshot(replacement("A"));
  await primary.replaceSnapshot(replacement("B"));
  assert.equal(primary.state.restoreGen,offline.state.restoreGen);
  assert.ok(primary.state.restoreId && offline.state.restoreId && primary.state.restoreId!==offline.state.restoreId);
  assert.ok(primary.state.replacedAt>=offline.state.replacedAt && offline.state.replacedAt>0);
  await offline.record([alertEvent]);
  const pending=storage.getItem("goodstretch_v4_fallback");
  for (const gen of [1,2]) {
    if (gen===2) {
      await primary.replaceSnapshot(replacement("C"));
      storage.setItem("goodstretch_v4_fallback",pending);
    }
    const name=gen===1 ? "B" : "C";
    for (let i=0;i<2;i++) {
      const saved=await db.read();
      assert.equal(saved.restoreId,primary.state.restoreId);
      assert.deepEqual(saved.sets,[lift(name)]);
      assert.deepEqual(saved.events,[session("event-"+name)]);
      assert.deepEqual(saved.safetyReport.redFlags,["weakness"]);
    }
    assert.equal(storage.getItem("goodstretch_v4_fallback"),null);
    if (gen===1) await assert.rejects(offline.savePrefs("theme"),{name:"AbortError"});
  }
  assert.ok(keys.length>=4 && keys.every(k=>k==="goodstretch_db"));
});
test("P0-B a newer fallback replacement wins as a unit and rejects writes from the losing primary",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const {app:primary,db}=await openTab({storage,indexedDB});
  const {app:offline}=await openTab({storage});
  await offline.replaceSnapshot({...store.migrateV2(),sets:[lift("A")]});
  await primary.replaceSnapshot({...store.migrateV2(),sets:[lift("B")],events:[alertEvent]});
  const pending=JSON.parse(storage.getItem("goodstretch_v4_fallback"));
  pending.replacedAt=primary.state.replacedAt+1;
  storage.setItem("goodstretch_v4_fallback",JSON.stringify(pending));
  const recovered=await db.read();
  assert.equal(recovered.restoreId,offline.state.restoreId);
  assert.deepEqual(recovered.sets,[lift("A")]);
  assert.deepEqual(recovered.events,[]);
  assert.deepEqual(recovered.safetyReport.redFlags,["weakness"]);
  await assert.rejects(primary.savePrefs("theme"),{name:"AbortError"});
  assert.deepEqual(primary.live.sets,[lift("A")]);
  await assertTrainingBlocked(primary);
});
test("P0-C explicit clearance is bound to the exact report rendered in the review form",async()=>{
  for (const change of [{redFlags:["numbness_tingling"],ts:200,id:"new"},{id:"different"},{ts:200},{redFlags:["numbness_tingling"]}]) {
    const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
    const {app:a,db}=await openTab({storage,indexedDB});
    const meta={...alertEvent.meta,ts:100};
    await a.record([{...alertEvent,meta}]);
    const {app:b}=await openTab({storage,indexedDB});
    const submit=async html=>{
      const data=new FormData();
      data.set("notes",""); data.set("clearFlags","on");
      data.set("flagReview",html.match(/name="flagReview" value="([^"]+)"/)[1]);
      await b.document.submit({preventDefault(){},target:{id:"checkIn",data,elements:{}}});
    };
    const review=b.checkIn(), newer={...meta,...change};
    await a.record([{...alertEvent,id:"new",meta:newer}]);
    const before=await db.read();
    await submit(review);
    assert.equal(b.ui.toasts.at(-1),"Review updated red flags");
    assert.ok(b.ui.renders>0);
    assert.deepEqual(b.context().latestAssessment.redFlags,newer.redFlags);
    assert.deepEqual((await db.read()).events,before.events);
    await assertTrainingBlocked(b);
    await submit(b.checkIn());
    assert.equal(b.ui.toasts.at(-1),"Check-in saved");
    assert.notEqual(planToday(b.context())[0].id,"safety");
  }
});
test("P0-C a marker-only update rejects a degraded clearance before writing any records",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const {app:primary}=await openTab({storage,indexedDB});
  const weakness={...alertEvent.meta,ts:100,redFlags:["weakness","radiating_leg_pain"]};
  await primary.record([{...alertEvent,meta:weakness}]);
  const {app:offline}=await openTab({storage});
  const ack=JSON.parse(decodeURIComponent(offline.checkIn().match(/name="flagReview" value="([^"]+)"/)[1]));
  assert.deepEqual(ack,{ackId:"a",ackTs:100,ackFlags:["radiating_leg_pain","weakness"]});
  const newer={id:"b",ts:200,date,redFlags:["numbness_tingling"]};
  await primary.record([{...alertEvent,id:"new",meta:newer}]);
  const clear={...alertEvent,id:"clear",meta:{id:"clear",date,ts:300,redFlags:[]}};
  await assert.rejects(offline.record([clear],[],null,null,false,ack),{name:"SafetyChanged"});
  assert.equal(storage.getItem("goodstretch_v4_fallback"),null);
  assert.deepEqual(offline.context().latestAssessment,newer);
  await assertTrainingBlocked(offline);
});
test("P0-1 primary safety metadata blocks degraded training and timers without a snapshot",async()=>{
  for (const flagged of [false,true]) {
    const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
    indexedDB.stores.get("sets").set("Bench",lift("Bench"));
    const db=await client({indexedDB,storage}).openDatabase();
    const app=client({initial:await db.read()});
    app.useDb(db);
    const meta={...alertEvent.meta,ts:date+"T10:00:00Z",notes:"private"};
    if (flagged) await app.record([{...alertEvent,meta}]);
    const marker=JSON.parse(storage.getItem("goodstretch_safety_v1"));
    assert.equal(marker.initialized,true);
    assert.deepEqual(marker.latestSafety,flagged ? {date,ts:meta.ts,redFlags:["weakness"]} : null);
    assert.equal(storage.getItem("goodstretch_v4_fallback"),null);
    const disk=await client({storage}).openDatabase(), offline=client({initial:await disk.read()});
    offline.useDb(disk);
    assert.deepEqual(planToday(offline.context()),[flagged ? {id:"safety",title:"Safety alert"} :
      {id:"safety",title:"Storage safety hold",storageHold:true}]);
    await assert.rejects(offline.logSets([lift("Squat")]),{name:"SafetyAlert"});
    await assert.rejects(offline.startTimer("timer",30),{name:"SafetyAlert"});
    assert.equal(offline.state.sets.length,0);
    if (!flagged) {
      await offline.record([{...alertEvent,meta:{...meta,redFlags:[]}}]);
      assert.notEqual(planToday(offline.context())[0].id,"safety");
      await offline.logSets([lift("Squat")]);
      assert.equal((await disk.read()).sets.length,1);
    }
  }
});
test("P0-2 a degraded restore replaces history and settings but keeps a concurrent primary flag",async()=>{
  const storage=recoveryStorage(), indexedDB=memoryIDB(store.migrateV2());
  const db=await client({indexedDB,storage}).openDatabase();
  const old=await db.read();
  await db.commit({...old,sets:[lift("Old")],events:[session("old")]});
  const disk=await client({storage}).openDatabase(), offline=client({initial:await disk.read()});
  offline.useDb(disk);
  const snapshot={...store.migrateV2(),currentDay:17,events:[session("new")],sets:[lift("New")]};
  await offline.replaceSnapshot(snapshot);
  await offline.savePrefs("theme");
  assert.equal(JSON.parse(storage.getItem("goodstretch_v4_fallback")).replacedGen,1);
  await db.commit(old,{events:[alertEvent]});
  for (let i=0;i<2;i++) {
    const saved=await db.read();
    assert.equal(saved.currentDay,17);
    assert.equal(saved.restoreGen,1);
    assert.deepEqual(saved.sets,snapshot.sets);
    assert.deepEqual(saved.events,snapshot.events);
    assert.deepEqual(saved.safetyReport.redFlags,["weakness"]);
    assert.equal(saved.replacedGen,undefined);
  }
  assert.equal(storage.getItem("goodstretch_v4_fallback"),null);
});
test("P0-3 today's flagged check-in stays open and needs affirmative clearance",async()=>{
  const initial={safetyReport:{date:rules.localDay(),ts:Date.now()-10000,redFlags:["weakness"]}};
  const app=client({initial}), html=app.progressView();
  assert.match(html,/role="alert".*Stop training.*Weakness.*emergency medical care/);
  assert.ok(html.indexOf('role="alert"')<html.indexOf('id="checkIn"') && html.indexOf('id="checkIn"')<html.indexOf('id="activity"'));
  assert.match(app.checkIn(),/^<details open>.*name="flag" value="weakness" checked.*Confirm red flags have cleared/s);
  const data=new FormData();
  for (const key of ["backPain","morningStiffness","notes"]) data.set(key,"0");
  const submit=()=>app.document.submit({preventDefault(){},target:{id:"checkIn",data,elements:{}}});
  await submit();
  assert.equal(app.ui.toasts.at(-1),"Confirm red flags have cleared");
  assert.equal(app.state.events.length,0);
  data.set("clearFlags","on");
  await submit();
  assert.equal(app.state.events.length,1);
  assert.notEqual(planToday(app.context())[0].id,"safety");
});
test("P0-3 an already-open clear form cannot erase another tab's new flag",async()=>{
  const {a,b,db}=await tabs(), data=new FormData();
  data.set("notes","");
  await a.record([alertEvent]);
  await b.document.submit({preventDefault(){},target:{id:"checkIn",data}});
  assert.equal(b.ui.toasts.at(-1),"Review updated red flags");
  assert.deepEqual((await db.read()).events,[alertEvent]);
  assert.match(b.checkIn(),/value="weakness" checked/);
});

test("A new check-in limits stale guided writes without preventing logging",async()=>{
  for (const rating of [{backPain:7},{morningStiffness:8},{morningStiffness:5}]) {
    const {a,b,db}=await tabs();
    await a.record([{...alertEvent,meta:{id:"local",date,redFlags:[],...rating}}]);
    await assert.rejects(b.record([session("squat")]),{name:"SafetyAlert"});
    await assert.rejects(b.save({training:true,guided:"standard"}),{name:"SafetyAlert"});
    await b.logSets([lift("Bench")]);
    assert.deepEqual((await db.read()).sets,[lift("Bench")]);
    if (rating.morningStiffness===5) await b.save({training:true,guided:"shorter"});
    else await assert.rejects(b.save({training:true,guided:"shorter"}),{name:"SafetyAlert"});
  }
});
