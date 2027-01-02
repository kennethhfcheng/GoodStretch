import test from "node:test";
import assert from "node:assert/strict";
import { data, read } from "./_fixtures.mjs";
import { client, memoryIDB, openTab, recoveryStorage } from "./_harness.mjs";
import { buildBackup } from "../../web/src/core/backup.js";
import { prescription } from "../../web/src/core/prescription.js";
import { aggregateDays, localDay, offsetDay } from "../../web/src/core/rules.js";
import { autoFill, moveDuration, picker, sequence, swipeDeck, swipeDuration, swipeMove } from "../../web/src/core/swipe.js";

const date = localDay();
const ids = moves => moves.map(m=>m.id);
const order = "E04 U03 E06 E05 U01 E02 S06 U04 E01 S02 E03 E10 E12 E11 U02 E07 E08 E09 S01 S03 S04 S05".split(" ");

test("Deck boosts only today's working sets and applies both flexion signals",()=>{
  const deck = (...sets) => swipeDeck({date,sets});
  assert.deepEqual(deck(),order);
  assert.deepEqual(deck({exercise:"Squat",warmup:true},{exercise:"Bench",date:offsetDay(date,-1)}),order);
  const lower = ["S06","S02","E06","E05","E01","E02"];
  const upper = ["U01","U03","U02","U04"];
  for (const set of [{exercise:"Deadlift"},{tags:["axial"]},{tags:["lower"]}])
    assert.deepEqual(deck(set).slice(0,6),lower);
  for (const set of [{exercise:"Bench Press"},{tags:["push"]},{tags:["upper"]}])
    assert.deepEqual(deck(set).slice(0,4),upper);
  const both = deck({tags:["bench","squat"]});
  assert.deepEqual(both.slice(0,10),[...lower,...upper]);
  assert.equal(new Set(both).size,22);
  for (const ctx of [{sensitivity:"flexion"},{latestAssessment:{trigger:"flexion"}}])
    assert.deepEqual(swipeDeck(ctx),order.filter(id=>id!=="E03"));
});

test("All 22 swipe prescriptions match motion, Auto side switches, holds and transition timing",()=>{
  const app = client();
  const manifest = JSON.parse(read("dist/motion/manifest.json"));
  const key = id=>id==="E11" ? "E11-full-reach" : id;
  const motion = {defaultVariant:id=>manifest[key(id)].variant};
  const expected = {E01:60,E02:32,E03:30,E04:56,E05:71,E06:67,E07:71,E08:87,E09:87,E10:40,E11:87,E12:87,
    S01:103,S02:87,S03:47,S04:45,S05:32,S06:87,U01:32,U02:40,U03:87,U04:56};
  const moves = sequence(Object.keys(data.exercises),motion);
  assert.equal(moves.length,22);
  for (const m of moves) {
    const p = prescription(m);
    assert.equal(p.sets,1);
    assert.equal(p.bilateral,Boolean(manifest[key(m.id)].workingSide),m.id);
    assert.equal(m.variant,({E03:"hug-30",E06:"kneel-30"})[m.id] ?? motion.defaultVariant(m.id),m.id);
    assert.equal(m.hold,data.exercises[m.id].defaultHold);
    assert.equal(m.rest,data.exercises[m.id].defaultRest);
    assert.equal(p.reps,m.hold>10 ? 0 : 8);
    assert.equal(moveDuration(m),expected[m.id],m.id);
    let step = {phase:"ready"}, sum = 0;
    do {
      step = app.nextPhase(step,p);
      sum += step.seconds || 0;
    } while (step.phase!=="log");
    assert.equal(sum,expected[m.id]);
  }
  assert.equal(swipeDuration([]),0);
  assert.equal(swipeDuration(moves),Object.values(expected).reduce((a,b)=>a+b)+21*15);
});

test("Flow minimizes transitions and always ends with Wall Breathing",()=>{
  assert.deepEqual(ids(sequence(order)),"U01 U04 S01 S02 S04 S05 S06 E06 E04 E12 E07 E08 E09 S03 U03 U02 E02 E05 E10 E11 E03 E01".split(" "));
});

test("Focus changes preserve decisions. Undo returns the last card, even after removal or review",()=>{
  const d = picker({});
  d.decide("U03","like");
  d.decide("E04","skip");
  d.decide("S06","skip");
  assert.deepEqual(d.history[0],{id:"U03",action:"like",prevIndex:1});
  assert.deepEqual(ids(d.picks()),["U03"]);
  assert.equal(d.remaining("U")[0],"U01");
  assert.equal(d.undo(),"S06");
  assert.equal(d.remaining()[0],"S06");
  d.decide("S06","skip");
  d.restore("skip","E");
  assert.ok(d.remaining().includes("E04"));
  assert.ok(!d.remaining().includes("S06"));
  d.restore("like","U03");
  assert.deepEqual(d.picks(),[]);
  d.undo();
  assert.equal(d.remaining()[0],"S06");
  assert.deepEqual(new Set(d.remaining()),new Set(order));
  assert.equal(d.undo(),undefined);
});

test("Auto-fill gives the closest reachable total, respecting focus, skips and the 45s ceiling",()=>{
  for (const target of [300,480,600]) {
    const d = picker({});
    d.decide("E04","like");
    d.decide("U03","skip");
    d.decide("E06","like");
    const fill = autoFill(d.picks(),d.remaining(),target);
    assert.equal(new Set(fill).size,fill.length);
    assert.ok(fill.every(id=>d.remaining().includes(id)));
    fill.forEach(id=>d.decide(id,"like"));
    assert.ok(Math.abs(swipeDuration(d.picks())-target)<=2);
    assert.deepEqual(autoFill(d.picks(),[],target),[]);
    assert.equal(d.undo(),fill.at(-1));
    assert.equal(d.remaining()[0],fill.at(-1));
  }
  const desk = picker({}).remaining("U");
  assert.deepEqual(autoFill([],desk,480),desk);
  assert.deepEqual(autoFill([swipeMove("E01")],["S01"],120),[]);
  assert.deepEqual(autoFill([swipeMove("E01")],["E04"],60),[]);
});

test("Tracking, red flags, storage hold, pause and caution gate both entry points and launches",async()=>{
  for (const initial of [{safetyAck:{version:1,mode:"tracking_only",ts:1}},{storageSafetyHold:true},
    ...[{redFlags:["weakness"]},{backPain:4},{morningStiffness:3}].map(a=>({assessments:[{scale:5,date,...a}]}))]) {
    const app = client({initial});
    assert.equal(app.canChooseSessions(),false);
    assert.doesNotMatch(app.todayView(),/swipeBuilder/);
    app.sheetActions.sessions();
    app.swipeBuilder();
    assert.equal(app.ui.sheet,undefined);
    await app.startSwipe(sequence(["E04"]),5,true);
    assert.ok(!app.auto && !app.state.swipeSession);
    app.state.swipeSession = {date,moves:sequence(["E04"])};
    app.practice.selection = "swipe";
    assert.notEqual(app.activeSession().id,"swipe");
  }
});

test("Invalid and expired sessions fall back. Fresh sensitivity excludes Knee Hug and changes the key",async()=>{
  const app = client();
  await app.startSwipe(sequence(["E03","E01"]),5);
  const before = app.activeSession();
  app.state.sensitivity = "flexion";
  assert.deepEqual(ids(app.activeSession().moves),["E01"]);
  assert.notEqual(app.activeSession().key,before.key);
  for (const moves of [[],[null],[{id:"E01"},{id:"constructor"}],[{id:"E03"}],{}]) {
    app.state.swipeSession = {date,moves};
    assert.notEqual(app.activeSession().id,"swipe");
  }
  app.state.swipeSession = {date:offsetDay(date,-1),moves:sequence(["E04"])};
  assert.notEqual(app.activeSession().id,"swipe");
});

test("Manual completion, undo, Progress, same-day rebuild and replay use scoped mobility keys",async()=>{
  const app = client();
  const moves = sequence(["E01","E04"]);
  await app.startSwipe(moves,8);
  assert.equal(app.navigation.page,"Today");
  assert.match(app.todayView(),/Swipe Routine · ~2 min/);
  const s = app.activeSession();
  await app.todayActions.done();
  assert.deepEqual(app.activeSession().checked,[true,false]);
  await app.startSwipe(sequence(["E04","E02"]),8);
  assert.notEqual(app.activeSession().key,s.key);
  assert.deepEqual(app.activeSession().checked,[false,false]);
  await app.startSwipe(moves,8);
  assert.equal(app.activeSession().index,1);
  await app.todayActions.done();
  assert.match(app.todayView(),/Routine complete/);
  const last = app.context().events.find(e=>e.k==="session");
  assert.equal(last.src,"mobility");
  assert.equal(last.meta.seconds,131);
  assert.equal(app.state.currentDay,1);
  assert.equal(aggregateDays(app.context().events)[date].mobility,true);
  await app.ui.undo();
  assert.deepEqual(app.activeSession().checked,[true,false]);
  await app.todayActions.done();
  await app.todayActions.replayDay();
  assert.equal(app.activeSession().key,s.key+"-r1");
  assert.deepEqual(app.activeSession().checked,[false,false]);
});

test("A new client reloads the same day's moves and current position, without adding a backup preference",async()=>{
  const env = {indexedDB:memoryIDB(client().state),storage:recoveryStorage()};
  const app = client(env);
  await app.loadStore();
  await app.startSwipe(sequence(["E04","U03","E01"]),10);
  await app.todayActions.done();
  app.todayActions.move(2);
  await app.savePrefs("positions");
  const next = client(env);
  await next.loadStore();
  assert.equal(next.practice.selection,"swipe");
  assert.equal(next.state.swipeSession.targetMin,10);
  assert.equal(next.activeSession().index,2);
  assert.deepEqual(next.activeSession().checked,[true,false,false]);
  assert.equal(buildBackup(next.state).state.swipeSession,undefined);
  await next.todayActions.done();
  await next.todayActions.done();
  await next.todayActions.replayDay();
  await next.todayActions.done();
  const replay = client(env);
  await replay.loadStore();
  assert.match(replay.activeSession().key,/-r1$/);
  assert.deepEqual(replay.activeSession().checked,[true,false,false]);
});

test("Rollover, a safety reset or a cross-tab restore clears the saved routine",async()=>{
  for (const reason of ["date","safety","restore"]) {
    const app = client();
    await app.startSwipe(sequence(["E01"]),5);
    if (reason==="date") {
      app.state.lastDate = offsetDay(date,-1);
      app.rollover();
    } else {
      const saved = structuredClone(app.state);
      if (reason==="restore") { saved.restoreGen++; saved.swipeSession = null; }
      else saved.storageSafetyHold = true;
      app.useDb({read:async()=>saved,commit:async()=>{}});
      await app.refreshDurable();
    }
    assert.equal(app.state.swipeSession,null);
    assert.equal(app.practice.selection,null);
  }
});

function showPage(app) {
  // Navigation hides #toast. Give it a separate hidden flag from the page.
  const query = app.document.querySelector.bind(app.document);
  app.document.querySelector = s => s==="#toast" ? {} : query(s);
  app.document.hidden = false;
}

test("Start Auto uses the swipe queue, ready cue, bilateral switches and completion log",async()=>{
  const app = client({initial:{voiceGuidance:false,zenMusic:false}});
  showPage(app);
  await app.startSwipe(sequence(["E06"]),5,true);
  assert.deepEqual(app.auto.opening,["setup_E06"]);
  assert.equal(app.auto.key,app.activeSession().key);
  for (const phase of ["active","switch","active"]) {
    app.auto.deadline = 0;
    app.syncAuto();
    assert.equal(app.auto.phase,phase);
  }
  app.auto.deadline = 0;
  app.syncAuto();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(app.auto,null);
  assert.equal(app.practice.completed.id,"swipe");
  assert.equal(app.context().events.find(e=>e.k==="session").meta.seconds,67);
});

test("Traditional Chinese covers entry, quick routines and the estimated session title",async()=>{
  const app = client({initial:{lang:"zh-Hant"}});
  app.sheetActions.sessions();
  assert.match(app.ui.sheet.html,/滑選伸展.*實驗功能.*向右滑動/s);
  await app.startSwipe(sequence(["E01"]),5);
  assert.match(app.todayView(),/滑選課程 · 約 1 分鐘/);
  assert.doesNotMatch(app.todayView(),/Swipe Routine|Swipe Builder/);
});

async function swipeTabs() {
  const initial = client({initial:{safetyAck:{version:1,mode:"full",ts:1},swipeSession:null}}).state;
  const writes = [];
  const env = {indexedDB:memoryIDB(initial,(store,row)=>writes.push([store,row])),storage:recoveryStorage()};
  const {app:a,db} = await openTab(env);
  const {app:b} = await openTab(env);
  showPage(b);
  assert.ok(a.canChooseSessions() && b.canChooseSessions());
  return {a,b,db,writes,env};
}

function assess(app,fields) {
  const meta = {id:"report",date,ts:Date.now(),scale:5,...fields};
  return app.record([{id:"check",date,k:"assess",src:"lb",ref:meta.id,meta}]);
}

test("Durable flexion preference or check-in blocks stale Manual, Auto and completion of Knee Hug",async()=>{
  for (const signal of ["sensitivity","trigger"]) for (const action of ["manual","auto","finish"]) {
    const {a,b,db,writes} = await swipeTabs();
    const moves = sequence(["E03"]);
    if (action==="finish") {
      await b.startSwipe(moves,5);
      assert.equal(b.activeSession().move.id,"E03");
    }
    if (signal==="trigger") await assess(a,{trigger:"flexion"});
    else await a.save({prefs:{sensitivity:"flexion",swipeSession:null}});
    // No broadcast delivery yet. The rejected transaction itself refreshes B.
    assert.ok(swipeDeck(b.context()).includes("E03"));
    writes.length = 0;
    await assert.rejects(action==="finish" ? b.todayActions.done() : b.startSwipe(moves,5,action==="auto"),
      {name:"SafetyChanged",message:"Check-in changed"});
    assert.deepEqual(writes,[]);
    const saved = await db.read();
    assert.equal(saved.swipeSession,null);
    assert.ok(!saved.events.some(e=>e.k==="move" || e.k==="session"));
    assert.ok(!swipeDeck(b.context()).includes("E03"));
    assert.ok(!b.auto && !b.state.swipeSession);
    assert.notEqual(b.activeSession().id,"swipe");
  }
});

test("Ignoring a sore check-in preserves flexion for launches and finishes, including legacy markers",async()=>{
  for (const legacy of [false,true]) for (const finish of [false,true]) {
    const {a,b,db,writes,env:{storage}} = await swipeTabs();
    const moves = sequence(["E03"]);
    if (finish) await b.startSwipe(moves,5);
    await assess(a,{backPain:3,trigger:"flexion"});
    await a.todayActions.checkInLimit("ignore");
    assert.equal(a.state.limitDecision.choice,"ignore");
    const key = "goodstretch_safety_v1", marker = JSON.parse(storage.getItem(key));
    assert.equal(marker.latestSafety.trigger,"flexion");
    if (legacy) {
      delete marker.latestSafety.trigger;
      storage.setItem(key,JSON.stringify(marker));
    }
    writes.length = 0;
    await assert.rejects(finish ? b.todayActions.done() : b.startSwipe(moves,5),{name:"SafetyChanged"});
    assert.deepEqual(writes,[]);
    const saved = await db.read();
    assert.equal(saved.swipeSession,null);
    assert.deepEqual(saved.events.map(e=>e.k),["assess"]);
  }
});

test("Restore preserves flexion across a stripped marker, degraded theme save, reload and Ignore",async()=>{
  for (const backPain of [3,4]) for (const offlineEdit of [false,true]) {
    const {a,db,env} = await swipeTabs();
    const backup = JSON.stringify(buildBackup(a.state));
    await assess(a,{backPain,trigger:"flexion"});
    const key = "goodstretch_safety_v1", marker = JSON.parse(env.storage.getItem(key));
    delete marker.latestSafety.trigger;
    env.storage.setItem(key,JSON.stringify(marker));
    if (offlineEdit) {
      const {app:offline} = await openTab({storage:env.storage});
      await offline.save({prefs:{theme:"dark"}});
      const pending = JSON.parse(env.storage.getItem("goodstretch_v4_fallback"));
      assert.equal(pending.safetyReport.id,"report");
      assert.equal(pending.safetyReport.trigger,undefined);
    }
    a.document.value = backup;
    await a.settingsActions.applyRestore();
    assert.equal(a.state.safetyReport.trigger,"flexion");
    assert.equal(JSON.parse(env.storage.getItem(key)).latestSafety.trigger,"flexion");
    const {app} = await openTab(env);
    await app.todayActions.checkInLimit("ignore");
    assert.equal(app.state.limitDecision.choice,"ignore");
    assert.equal((await db.read()).safetyReport.trigger,"flexion");
    assert.ok(!swipeDeck(app.context()).includes("E03"));
    await assert.rejects(app.save({training:true,guided:"standard",e03:true}),{name:"SafetyChanged"});
  }
});

test("Today Auto and manual timer recheck durable flexion on an already open swipe routine",async()=>{
  for (const auto of [true,false]) {
    const {a,b,writes} = await swipeTabs();
    await b.startSwipe(sequence(auto ? ["E04","E03"] : ["E03","E01"]),5);
    const s = b.activeSession();
    assert.equal(s.move.id,auto ? "E04" : "E03");
    await a.save({prefs:{sensitivity:"flexion"}});
    writes.length = 0;
    const meta = {date,key:s.key,index:s.index,moveId:s.move.id,variant:s.variant,purpose:"hold"};
    await assert.rejects(auto ? b.autoActions.startAuto() : b.startTimer("timer",30,Date.now(),meta),
      {name:"SafetyChanged"});
    assert.ok(!b.auto && !b.state.timer);
    assert.deepEqual(writes,[]);
  }
});

test("A flexion change after the timer preflight cancels the pending Knee Hug timer",async()=>{
  const {a,b,db} = await swipeTabs();
  await b.startSwipe(sequence(["E03"]),5);
  const {key,index,variant} = b.activeSession();
  let scheduled = false;
  b.useDb({...db,async commit(state,changes,...args) {
    if (changes.prefs?.timer) {
      scheduled = true;
      await a.save({prefs:{sensitivity:"flexion"}});
    }
    return db.commit(state,changes,...args);
  }});
  await assert.rejects(b.startTimer("timer",30,Date.now(),{date,key,index,variant,moveId:"E03",purpose:"hold"}),
    {name:"SafetyChanged"});
  assert.ok(scheduled && !b.state.timer);
  await b.save();
  assert.ok(!(await db.read()).timer);
});

test("Replay of Knee Hug alone cannot start a swipe or daily round before or after notification",async()=>{
  for (const notified of [false,true]) {
    const {a,b,db,writes} = await swipeTabs();
    await b.startSwipe(sequence(["E03"]),5);
    await b.todayActions.done();
    assert.equal(b.practice.completed.id,"swipe");
    await a.save({prefs:{sensitivity:"flexion"}});
    if (notified) await b.refreshDurable();
    writes.length = 0;
    await b.todayActions.replayDay();
    assert.deepEqual(writes,[]);
    assert.deepEqual(b.replayRound,{});
    assert.equal(b.practice.selection,null);
    assert.equal(b.activeSession().key,"d-1");
    assert.equal(b.state.swipeSession.round,0);
    assert.equal((await db.read()).swipeSession.round,0);
    if (!notified) assert.equal(b.ui.toasts.at(-1),"Check-in changed");
  }
});

test("Double Replay during a delayed swipe commit never starts a daily round, even on rejection",async()=>{
  for (const reject of [false,true]) {
    const {a,b,db} = await swipeTabs();
    await b.startSwipe(sequence(["E03"]),5);
    await b.todayActions.done();
    const completed = b.practice.completed;
    await a.startSwipe(sequence(["U03"]),5);
    await b.refreshDurable();
    const prior = b.state.swipeSession;
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    let attempts = 0;
    b.useDb({...db,async commit(...args) {
      attempts++;
      entered.resolve();
      await release.promise;
      return db.commit(...args);
    }});
    const first = b.todayActions.replayDay();
    await entered.promise;
    const second = b.todayActions.replayDay();
    const repeat = b.todayActions.repeat();
    assert.equal(b.practice.completed,completed);
    assert.equal(b.practice.selection,null);
    assert.equal(b.state.swipeSession,prior);
    assert.deepEqual(b.replayRound,{});
    if (reject) await a.save({prefs:{sensitivity:"flexion"}});
    release.resolve();
    await Promise.all([first,second,repeat]);
    assert.equal(attempts,1);
    assert.deepEqual(b.replayRound,reject ? {} : {"swipe-E03":1});
    assert.equal(b.practice.selection,reject ? null : "swipe");
    assert.equal(b.practice.completed,reject ? completed : null);
    assert.equal(b.activeSession().key,reject ? "d-1" : "swipe-E03-r1");
    assert.equal((await db.read()).swipeSession.baseKey,reject ? "swipe-U03" : "swipe-E03");
    if (reject) {
      assert.equal(b.ui.toasts.at(-1),"Check-in changed");
      await b.todayActions.replayDay();
      assert.equal(b.practice.completed,null);
      assert.deepEqual(b.replayRound,{});
    }
  }
});

test("Pending flexion blocks IDB swipe launches and finishes and survives recovery and retry",async()=>{
  for (const finish of [false,true]) {
    const {b,db,env,writes} = await swipeTabs();
    const moves = sequence(["E03"]);
    if (finish) await b.startSwipe(moves,5);
    assert.equal((await db.read()).sensitivity,"standard");
    env.storage.setItem("goodstretch_v4_fallback",JSON.stringify({...b.state,sensitivity:"flexion",fallbackDirty:true}));
    writes.length = 0;
    await assert.rejects(finish ? b.todayActions.done() : b.startSwipe(moves,5),{name:"SafetyChanged"});
    // Recovery may merge preferences while refreshing after the rejection.
    assert.ok(writes.every(([store])=>store==="kv"));
    const saved = await db.read();
    assert.equal(env.storage.getItem("goodstretch_v4_fallback"),null);
    assert.equal(saved.sensitivity,"flexion");
    assert.equal(b.state.sensitivity,"flexion");
    assert.ok(!swipeDeck(b.context()).includes("E03"));
    await b.startSwipe(moves,5);
    assert.notEqual(b.activeSession().id,"swipe");
    await assert.rejects(b.save({training:true,guided:"standard",prefs:{swipeSession:{moves}}}),{name:"SafetyChanged"});
    assert.deepEqual(saved.events,[]);
    if (!finish) assert.equal(saved.swipeSession,null);
  }
});

test("Primary flexion blocks a degraded tab until Standard is restored, even across unrelated offline writes",async()=>{
  const {a,env:{storage}} = await swipeTabs();
  await assess(a,{backPain:0});
  storage.setItem("goodstretch_v4_fallback",JSON.stringify({...a.state,fallbackDirty:true}));
  const {app} = await openTab({storage});
  showPage(app);
  await a.save({prefs:{sensitivity:"flexion"}});
  await app.savePrefs("theme");
  await assert.rejects(app.startSwipe(sequence(["E03"]),5),{name:"SafetyChanged"});
  assert.ok(!swipeDeck(app.context()).includes("E03"));
  await a.save({prefs:{sensitivity:"standard"}});
  assert.equal(JSON.parse(storage.getItem("goodstretch_safety_v1")).flexion,undefined);
  await app.refreshDurable();
  await app.startSwipe(sequence(["E03"]),5);
  assert.equal(app.activeSession().move.id,"E03");
});

test("A preference alone publishes and clears flexion with or without acknowledgement",async()=>{
  for (const primary of [true,false]) for (const safetyAck of [null,{version:1,mode:"full",ts:1}]) {
    const storage = recoveryStorage();
    const initial = client({initial:{safetyAck}}).state;
    if (!primary && safetyAck) storage.setItem("goodstretch_v4_fallback",JSON.stringify(initial));
    const {app} = await openTab({storage,indexedDB:primary && memoryIDB(initial)});
    for (const sensitivity of ["flexion","standard"]) {
      await app.save({prefs:{sensitivity}});
      const marker = JSON.parse(storage.getItem("goodstretch_safety_v1"));
      assert.deepEqual(marker,{initialized:true,latestSafety:null,...(primary ? {restoreGen:0} : {}),
        ...(safetyAck ? {safetyAck} : {}),
        ...(sensitivity==="flexion" ? {flexion:true} : {})});
    }
  }
});

test("Primary tracking-only blocks stale degraded Manual, Auto and Done and refreshes consent",async()=>{
  for (const action of ["manual","auto","done"]) {
    const {a,env:{storage},db} = await swipeTabs();
    const key = "goodstretch_v4_fallback", moves = sequence(["E04"]);
    await a.save({prefs:{sensitivity:"standard"}});
    storage.setItem(key,JSON.stringify({...a.state,fallbackDirty:false}));
    const {app} = await openTab({storage});
    showPage(app);
    assert.ok(app.canChooseSessions());
    if (action==="done") await app.startSwipe(moves,5);
    await a.settingsActions.setMode("tracking_only");
    await app.save({prefs:{theme:"dark"}});
    assert.equal(JSON.parse(storage.getItem(key)).safetyAck.mode,"full");
    assert.ok(app.canChooseSessions());
    await assert.rejects(action==="done" ? app.todayActions.done() : app.startSwipe(moves,5,action==="auto"),
      {name:"SafetyAlert",message:"Guided exercise paused"});
    assert.deepEqual(app.state.safetyAck,a.state.safetyAck);
    assert.ok(!app.canChooseSessions() && !app.auto && !app.state.swipeSession);
    await assert.rejects(app.save({training:true,guided:"standard"}),{name:"SafetyAlert"});
    const recovered = await db.read();
    assert.equal(storage.getItem(key),null);
    assert.equal(recovered.swipeSession,null);
    assert.deepEqual(recovered.events,[]);
    assert.deepEqual(recovered.safetyAck,a.state.safetyAck);
  }
});

test("A newer primary full acknowledgement reopens guided training in a degraded tab",async()=>{
  const {a,env:{storage}} = await swipeTabs();
  storage.setItem("goodstretch_v4_fallback",JSON.stringify({...a.state,fallbackDirty:true,
    safetyAck:{version:1,mode:"tracking_only",ts:2}}));
  const {app} = await openTab({storage});
  assert.ok(!app.canChooseSessions());
  await a.save({prefs:{safetyAck:{version:1,mode:"full",ts:3}}});
  await app.refreshDurable();
  assert.equal(app.state.safetyAck.ts,3);
  await app.startSwipe(sequence(["E04"]),5);
  assert.equal(app.activeSession().id,"swipe");
});

test("A newer tracking-only choice in a degraded tab blocks a stale primary launch",async()=>{
  const {b,env:{storage},db} = await swipeTabs();
  const {app} = await openTab({storage});
  await app.settingsActions.setMode("tracking_only");
  await assert.rejects(b.startSwipe(sequence(["E04"]),5),{name:"SafetyAlert"});
  assert.equal(b.state.safetyAck.mode,"tracking_only");
  assert.equal((await db.read()).swipeSession,null);
});

test("Only an explicit degraded flexion edit survives a theme save and overrides primary Standard",async()=>{
  for (const explicit of [false,true]) {
    const {b,env} = await swipeTabs();
    const {storage} = env, key = "goodstretch_v4_fallback";
    storage.setItem(key,JSON.stringify({...b.state,fallbackDirty:false,sensitivity:"flexion"}));
    const {app} = await openTab({storage});
    if (explicit) await app.save({prefs:{sensitivity:"flexion"}});
    await app.save({prefs:{theme:"dark"}});
    assert.equal(!!JSON.parse(storage.getItem("goodstretch_safety_v1")).flexion,explicit);
    const launch = b.startSwipe(sequence(["E03"]),5);
    if (explicit) await assert.rejects(launch,{name:"SafetyChanged"});
    else {
      await launch;
      assert.equal(b.activeSession().move.id,"E03");
      await b.todayActions.done();
    }
    const {app:reloaded} = await openTab(env);
    assert.equal(storage.getItem(key),null);
    assert.equal(reloaded.state.sensitivity,explicit ? "flexion" : "standard");
    assert.equal(reloaded.state.sensitivityEdited,undefined);
    assert.deepEqual(reloaded.state.events.map(e=>e.k),explicit ? [] : ["move","session"]);
  }
});

test("A clean legacy fallback cannot override primary Standard or guided mode",async()=>{
  const {b,env:{storage}} = await swipeTabs();
  storage.setItem("goodstretch_v4_fallback",JSON.stringify({...b.state,fallbackDirty:false,
    sensitivity:"flexion",safetyAck:{version:1,mode:"tracking_only",ts:2}}));
  await b.startSwipe(sequence(["E03"]),5);
  assert.equal(b.activeSession().move.id,"E03");
});

test("V4A1 stale tabs cannot start Manual or Auto after a red flag, pain 4, stiffness 3 or tracking only",async()=>{
  for (const change of [{redFlags:["weakness"]},{backPain:4},{morningStiffness:3},"tracking_only"]) {
    for (const auto of [false,true]) {
      const {a,b,db} = await swipeTabs();
      if (change==="tracking_only") await a.settingsActions.setMode(change);
      else await assess(a,change);
      assert.ok(b.canChooseSessions());
      await assert.rejects(b.startSwipe(sequence(["E04"]),5,auto),{name:"SafetyAlert"});
      assert.equal((await db.read()).swipeSession,null);
      assert.equal(b.state.swipeSession,null);
      assert.equal(b.practice.selection,null);
      assert.ok(!b.auto);
      assert.equal(b.navigation.page,"Lift");
    }
  }
});

test("A failed swipe preference commit leaves the prior selection intact and never starts Auto",async()=>{
  const prior = {date,moves:sequence(["U03"])};
  const app = client({initial:{swipeSession:prior},commit:async (_,changes)=>{
    if (changes.prefs?.swipeSession) throw Error("quota");
  }});
  showPage(app);
  app.practice.selection = "posture";
  let starts = 0;
  app.autoActions.startAuto = ()=>starts++;
  await assert.rejects(app.startSwipe(sequence(["E04"]),5,true),/quota/);
  assert.equal(starts,0);
  assert.equal(app.state.swipeSession,prior);
  assert.equal(app.practice.selection,"posture");
  assert.equal(app.navigation.page,"Lift");
  assert.ok(!app.auto);
});

test("A partial replay survives building a different routine, rebuilding and reloading until rollover",async()=>{
  const {a,env} = await swipeTabs();
  const moves = sequence(["E04","E01"]);
  await a.startSwipe(moves,5);
  await a.todayActions.done();
  await a.todayActions.done();
  await a.todayActions.replayDay();
  await a.todayActions.done();
  await a.startSwipe(sequence(["U03"]),5);
  await a.startSwipe(moves,5);
  const next = client(env);
  await next.loadStore();
  for (const tab of [a,next]) {
    assert.equal(tab.activeSession().key,"swipe-E04E01-r1");
    assert.deepEqual(tab.activeSession().checked,[true,false]);
  }
  assert.equal(a.replayRound["swipe-E04E01"],1);
  a.state.lastDate = offsetDay(date,-1);
  a.rollover();
  assert.deepEqual(a.replayRound,{});
});

test("Rebuilding after reload skips all completed rounds in one guarded preference write",async()=>{
  const {a,env,writes} = await swipeTabs();
  const moves = sequence(["E04"]);
  await a.startSwipe(moves,5);
  await a.todayActions.done();
  await a.todayActions.replayDay();
  await a.todayActions.done();
  await a.startSwipe(sequence(["U03"]),5);
  const next = client(env);
  await next.loadStore();
  writes.length = 0;
  await next.startSwipe(moves,5);
  assert.equal(writes.length,1);
  assert.equal(writes[0][0],"kv");
  assert.equal(writes[0][1].value.swipeSession.round,2);
  assert.equal(next.activeSession().key,"swipe-E04-r2");
  assert.deepEqual(next.activeSession().checked,[false]);
});

test("Replay belongs to this tab's completion even after a sibling starts a different routine",async()=>{
  const {a,b} = await swipeTabs();
  await a.startSwipe(sequence(["E04"]),5);
  await a.todayActions.done();
  await b.startSwipe(sequence(["U03"]),5);
  await a.refreshDurable();
  assert.deepEqual(ids(a.state.swipeSession.moves),["U03"]);
  await a.todayActions.replayDay();
  assert.equal(a.activeSession().key,"swipe-E04-r1");
  assert.deepEqual(ids(a.activeSession().moves),["E04"]);
});

test("Active playback survives unrelated writes but respects an explicit clear and a post-restore routine",async()=>{
  const {a,b,db,writes} = await swipeTabs();
  await a.startSwipe(sequence(["E04"]),5);
  await b.startSwipe(sequence(["U03"]),5);
  await a.refreshDurable();
  assert.equal(a.activeSession().move.id,"E04");
  await b.save({prefs:{swipeSession:null}});
  await a.refreshDurable();
  assert.equal(a.state.swipeSession,null);
  await a.startSwipe(sequence(["E04"]),5);
  a.replayRound["swipe-E04"] = 1;
  await b.replaceSnapshot(client({initial:{swipeSession:null}}).state);
  await b.startSwipe(sequence(["U03"]),5);
  writes.length = 0;
  await a.refreshDurable();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(writes,[]);
  assert.deepEqual(a.replayRound,{});
  assert.equal(a.practice.selection,null);
  assert.deepEqual(ids(a.state.swipeSession.moves),["U03"]);
  assert.deepEqual(ids((await db.read()).swipeSession.moves),["U03"]);
});

test("Restoring a backup in this tab resets replay rounds before rebuilding",async()=>{
  const {a} = await swipeTabs();
  const backup = JSON.stringify(buildBackup(a.state)), moves = sequence(["E04"]);
  await a.startSwipe(moves,5);
  await a.todayActions.done();
  await a.todayActions.replayDay();
  assert.equal(a.activeSession().key,"swipe-E04-r1");
  a.document.value = backup;
  await a.settingsActions.applyRestore();
  assert.deepEqual(a.replayRound,{});
  await a.startSwipe(moves,5);
  assert.equal(a.state.swipeSession.round,0);
  assert.equal(a.activeSession().key,"swipe-E04");
});

test("Choosing Daily Mobility in a sibling tab clears swipe selection and redraws Today",async()=>{
  const {a,env} = await swipeTabs();
  await a.startSwipe(sequence(["E04"]),5);
  const b = client(env);
  await b.loadStore();
  assert.equal(a.practice.selection,"swipe");
  a.document.activeElement = null;
  const before = a.ui.renders;
  b.todayActions.choose("lb");
  await b.save(); // Drain the preference write before delivering the notification.
  assert.ok(env.storage.getItem("goodstretch_v4"));
  await a.refreshDurable();
  assert.equal(a.state.swipeSession,null);
  assert.equal(a.practice.selection,null);
  assert.ok(a.ui.renders>before);
  assert.equal(a.activeSession().id,"lb");
});

test("Swipe, saved custom, Quick and Daily selections replace each other without reviving Swipe on reload",async()=>{
  const {a,db,env} = await swipeTabs();
  const routine = {id:"desk",name:"Desk",moves:[{id:"E06",sets:2,hold:10,rest:0}]};
  await a.editPref("stretchRoutines",()=>[routine]);
  a.sheetActions.sessions();
  for (const action of ["buildStretch","editStretch","importRoutine","swipeBuilder"])
    assert.ok(a.ui.sheet.html.includes('data-action="'+action+'"'));
  for (const id of ["custom:desk","squat","lb"]) {
    await a.startSwipe(sequence(["E04"]),5);
    assert.equal(a.activeSession().id,"swipe");
    a.todayActions.choose(id);
    await a.save();
    assert.equal(a.activeSession().id,id);
    assert.equal(a.state.swipeSession,null);
    assert.equal((await db.read()).swipeSession,null);
    const fresh = client(env);
    await fresh.loadStore();
    assert.notEqual(fresh.activeSession().id,"swipe");
    assert.deepEqual(fresh.state.stretchRoutines,[routine]);
  }
  a.todayActions.choose("custom:removed");
  assert.equal(a.activeSession().id,"missing");
  await a.startSwipe(sequence(["E04"]),5);
  assert.equal(a.practice.missing,false);
  assert.equal(a.activeSession().id,"swipe");
});

test("Agent Start Now clears Swipe and YouTube consent stays local to the imported routine",async()=>{
  const {b,db} = await swipeTabs();
  await b.startSwipe(sequence(["E04"]),5);
  b.document.value = JSON.stringify({schema:"goodstretch.routine.v1",name:"Desk",
    moves:[{name:"Wall",youtube:"Abc-def_109"}]});
  b.stretchActions.previewRoutine();
  b.document.checked = true;
  await b.stretchActions.acceptRoutine();
  await b.autoActions.startAuto();
  assert.equal(b.activeSession().src,"custom");
  assert.equal(b.auto.youtube,true);
  assert.equal((await db.read()).swipeSession,null);
  await b.startSwipe(sequence(["E04"]),5,true);
  assert.equal(b.auto.key,"swipe-E04");
  assert.equal(b.auto.youtube,false);
  b.autoActions.exitAuto();
  assert.deepEqual(b.state.stretchRoutines,[]);
});

test("Fallback recovery keeps community edits while blocking stale Knee Hug in a custom Auto routine",async()=>{
  const {a,b,env,db} = await swipeTabs();
  const routine = {id:"r",name:"Back",useYoutubeInAuto:true,
    moves:[{id:"E03",sets:1,hold:30,rest:0,video:{id:"Abc-def_109"}}]};
  await a.editPref("stretchRoutines",()=>[routine]);
  await a.editPref("plateInventory",()=>({10:2,20:3}));
  await b.refreshDurable();
  b.todayActions.choose("custom:r");
  env.storage.setItem("goodstretch_v4_fallback",JSON.stringify({...a.state,fallbackDirty:true,
    sensitivity:"flexion",plateEdits:{10:1},plateInventory:{10:1,20:99},exerciseNotes:{Squat:"Rack 2"}}));
  await assert.rejects(b.autoActions.startAuto(),{name:"SafetyChanged"});
  assert.ok(!b.auto);
  assert.equal(b.activeSession().move.id,"E01");
  assert.equal(b.activeSession().move.video,undefined);
  const saved = await db.read();
  assert.equal(saved.sensitivity,"flexion");
  assert.deepEqual(saved.plateInventory,{10:1,20:3});
  assert.deepEqual(saved.exerciseNotes,{Squat:"Rack 2"});
  assert.deepEqual(saved.stretchRoutines,[routine]);
});

test("Accepting a check-in limit clears an ignored limit's swipe routine atomically",async()=>{
  const {a,db} = await swipeTabs();
  await assess(a,{morningStiffness:3});
  await a.todayActions.checkInLimit("ignore");
  await a.startSwipe(sequence(["E04"]),5);
  assert.equal(a.activeSession().id,"swipe");
  await a.todayActions.checkInLimit("accept");
  const saved = await db.read();
  assert.equal(saved.limitDecision.choice,"accept");
  assert.equal(saved.swipeSession,null);
  assert.equal(a.state.swipeSession,null);
  assert.equal(a.practice.selection,null);
});

test("Backup restore keeps safetyAck consistent between IDB and marker in both directions",async()=>{
  for (const [restored,newer] of [["full","tracking_only"],["tracking_only","full"]]) {
    const {a,env:{storage}} = await swipeTabs();
    a.state.safetyAck = {version:1,mode:restored,ts:100};
    await a.savePrefs("safetyAck");
    const backup = JSON.stringify(buildBackup(a.state));
    a.state.safetyAck = {version:1,mode:newer,ts:200};
    await a.savePrefs("safetyAck");
    a.document.value = backup;
    await a.settingsActions.applyRestore();
    assert.equal(a.state.safetyAck.mode,restored);
    assert.equal(JSON.parse(storage.getItem("goodstretch_safety_v1")).safetyAck.mode,restored);
    if (restored==="full") {
      await a.startSwipe(sequence(["E04"]),5);
      assert.equal(a.activeSession().id,"swipe");
    } else {
      await assert.rejects(a.save({training:true,guided:"standard",prefs:{swipeSession:{date,moves:sequence(["E04"])}}}),{name:"SafetyAlert"});
    }
  }
});

test("Safety-only recovery merges newer degraded tracking_only and syncs marker cleanly",async()=>{
  const {a,env} = await swipeTabs();
  a.state.safetyAck = {version:1,mode:"full",ts:100};
  await a.savePrefs("safetyAck");
  const backup = JSON.stringify(buildBackup(a.state));
  a.document.value = backup;
  await a.settingsActions.applyRestore();
  env.storage.setItem("goodstretch_v4_fallback",JSON.stringify({
    ...a.state,restoreGen:0,restoreId:"old",safetyAck:{version:1,mode:"tracking_only",ts:200},fallbackDirty:true
  }));
  const fresh = client(env);
  await fresh.loadStore();
  assert.equal(fresh.state.safetyAck.mode,"tracking_only");
  assert.equal(JSON.parse(env.storage.getItem("goodstretch_safety_v1")).safetyAck.mode,"tracking_only");
});

test("Non-restore recovery preserves flexion trigger from primary events and legacy dirty flexion across theme edits",async()=>{
  const {a,env} = await swipeTabs();
  await assess(a,{backPain:3,trigger:"flexion"});
  const stripped = JSON.parse(env.storage.getItem("goodstretch_safety_v1"));
  delete stripped.latestSafety.trigger;
  env.storage.setItem("goodstretch_safety_v1",JSON.stringify(stripped));
  env.storage.setItem("goodstretch_v4_fallback",JSON.stringify({
    ...a.state,events:[],sets:[],safetyReport:{...stripped.latestSafety,id:stripped.latestSafetyId},
    sensitivity:"flexion",fallbackDirty:true
  }));
  const {app:degraded} = await openTab({storage:env.storage});
  degraded.state.theme = "dark";
  await degraded.savePrefs("theme");
  const recovered = client(env);
  await recovered.loadStore();
  assert.equal(recovered.state.sensitivity,"flexion");
  assert.equal(recovered.context().latestAssessment.trigger,"flexion");
  await recovered.todayActions.checkInLimit("ignore");
  assert.ok(!swipeDeck(recovered.context()).includes("E03"));
});

test("Swipe-source fallbackEdits deletes offline-removed routine without overwriting untouched primary routine",async()=>{
  const {a,env} = await swipeTabs();
  const r1 = {id:"r1",name:"Push",exercises:["Bench Press"]};
  const r2New = {id:"r2",name:"Pull",exercises:["Pull-Up","Face Pull"]};
  const r2Old = {id:"r2",name:"Pull",exercises:["Pull-Up"]};
  a.state.routines = [r1,r2New];
  await a.savePrefs("routines");
  env.storage.setItem("goodstretch_v4_fallback",JSON.stringify({
    ...a.state,events:[],sets:[],routines:[r2Old],fallbackEdits:{routines:["r1"]},fallbackDirty:true
  }));
  const first = client(env);
  await first.loadStore();
  assert.deepEqual(first.state.routines,[r2New]);
  assert.equal(env.storage.getItem("goodstretch_v4_fallback"),null);
  const second = client(env);
  await second.loadStore();
  assert.deepEqual(second.state.routines,[r2New]);
});

test("Choosing Daily Mobility in an already-open sibling window clears Swipe durably",async()=>{
  const {a,b,env} = await swipeTabs();
  await a.startSwipe(sequence(["E04"]),5);
  assert.equal(a.activeSession().id,"swipe");
  // Simulate B choosing Daily Mobility before receiving any visibility refresh
  b.todayActions.choose("lb");
  await b.save();
  await a.refreshDurable();
  assert.equal(a.activeSession().id,"lb");
  assert.equal(b.activeSession().id,"lb");
  const reloaded = client(env);
  await reloaded.loadStore();
  assert.equal(reloaded.activeSession().id,"lb");
});
