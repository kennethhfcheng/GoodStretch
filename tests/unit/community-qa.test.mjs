import test from "node:test";
import assert from "node:assert/strict";
import { client, memoryIDB, openTab, recoveryStorage } from "./_harness.mjs";
import { localDay, offsetDay } from "../../web/src/core/rules.js";
import { sequence, swipeDeck } from "../../web/src/core/swipe.js";

const date = localDay(), fallback = "goodstretch_v4_fallback", marker = "goodstretch_safety_v1";
const seed = initial => client({initial:{voiceGuidance:false,zenMusic:false,swipeSession:null,...initial}}).state;
async function setup(initial) {
  const env = {indexedDB:memoryIDB(seed(initial)),storage:recoveryStorage()};
  const {app:a,db} = await openTab(env), {app:b} = await openTab(env);
  const snapshot = patch => env.storage.setItem(fallback,JSON.stringify({...a.state,fallbackDirty:false,...patch}));
  const offline = async () => (await openTab({storage:env.storage})).app;
  const reload = async () => { const app=client(env); await app.loadStore(); return app; };
  return {a,b,db,env,snapshot,offline,reload};
}
function show(app) {
  const find = app.document.querySelector.bind(app.document);
  app.document.querySelector = s=>s==="#toast" ? {} : find(s);
  app.document.hidden = false;
  app.navigation.page = "Today";
}
function assess(app,fields) {
  const meta = {id:"report",date,ts:Date.now()-1000,scale:5,...fields};
  return app.record([{id:"check",date,k:"assess",src:"lb",ref:meta.id,meta}]);
}
const settle = () => new Promise(resolve=>setImmediate(resolve));

test("RT1-1 Auto rechecks Knee Hug before ready, Skip and active even without a broadcast",async()=>{
  for (const step of ["log","skip","active"]) {
    const {a,b,db} = await setup();
    show(b);
    await b.startSwipe(sequence(["E04","E03"]),5,true);
    await b.autoActions.skipAuto();
    assert.equal(b.auto.code,"E04");
    if (step==="active") {
      await b.autoActions.skipAuto();
      assert.equal(b.auto.code,"E03");
      assert.equal(b.auto.phase,"ready");
    }
    await a.save({prefs:{sensitivity:"flexion"}});
    if (step==="skip") await b.autoActions.skipAuto();
    else {
      b.auto.deadline = 0;
      b.syncAuto();
      for (let i=0;i<12 && b.auto;i++) {
        assert.equal(b.auto.code==="E03" && (step!=="active" || b.auto.phase==="active"),false);
        await settle();
      }
    }
    assert.equal(b.auto,null);
    assert.equal(b.state.sensitivity,"flexion");
    assert.deepEqual((await db.read()).events.map(e=>e.ref),step==="log" ? ["E04"] : []);
  }
});

test("RT1-2 stiffness-only Welcome retains primary flexion when a snapshot or both marker copies lost it",async()=>{
  for (const stripped of [false,true]) {
    const {a,env:{storage},snapshot,offline,reload} = await setup();
    await assess(a,{trigger:"flexion",backPain:0});
    const stale = structuredClone(a.state);
    delete stale.events[0].meta.trigger;
    delete stale.assessments[0].trigger;
    snapshot(stale);
    if (stripped) {
      const m = JSON.parse(storage.getItem(marker));
      delete m.latestSafety.trigger;
      storage.setItem(marker,JSON.stringify(m));
    }
    const tab = await offline();
    if (!stripped) assert.equal(tab.context().latestAssessment.trigger,"flexion");
    await tab.saveWelcome(1);
    if (!stripped) assert.equal(tab.context().latestAssessment.trigger,"flexion");
    for (let pass=0;pass<2;pass++) {
      const app = await reload(), latest = app.context().latestAssessment;
      assert.deepEqual([latest.backPain,latest.morningStiffness,latest.trigger],[0,1,"flexion"]);
      assert.ok(!swipeDeck(app.context()).includes("E03"));
      await assert.rejects(app.save({training:true,guided:"standard",e03:true}),{name:"SafetyChanged"});
    }
  }
});

test("RT1-3 only a later explicit offline flexion edit survives a primary replacement",async()=>{
  for (const after of [true,false]) {
    const {a,offline,reload,env} = await setup();
    const first = await offline();
    await first.save({prefs:{theme:"dark"}});
    if (!after) await first.save({prefs:{sensitivity:"flexion"}});
    await a.replaceSnapshot(seed());
    if (after) await (await offline()).save({prefs:{sensitivity:"flexion"}});
    const recovered = await reload();
    assert.equal(recovered.state.sensitivity,after ? "flexion" : "standard");
    const saved = env.indexedDB.stores.get("kv").get("state").value;
    assert.equal(saved.sensitivityAt,undefined);
    assert.equal(saved.sensitivityEdited,undefined);
    assert.equal((await reload()).state.sensitivity,recovered.state.sensitivity);
  }
});

test("RT1-4 stale Agent Start Now cannot choose a guided routine after a durable hold or flexion",async()=>{
  for (const signal of ["flexion","tracking_only",{backPain:4},{redFlags:["weakness"]}]) {
    const {a,b} = await setup();
    b.document.value = JSON.stringify({schema:"goodstretch.routine.v1",name:"Desk",moves:[{id:"E03"}]});
    b.stretchActions.previewRoutine();
    if (signal==="flexion") await a.save({prefs:{sensitivity:signal}});
    else if (signal==="tracking_only") await a.settingsActions.setMode(signal);
    else await assess(a,signal);
    await assert.rejects(b.stretchActions.acceptRoutine(),{name:signal==="flexion" ? "SafetyChanged" : "SafetyAlert"});
    assert.ok(!b.practice.generated && !b.practice.selection);
    assert.doesNotMatch(b.todayView(),/<h2>Knee Hug/);
  }
});

test("RT1-5 clean offline snapshots journal only edited items, including notes and plates",async()=>{
  const library = v => ({custom:[{exercise:"Curl",rest:v}],routines:[{id:"r",name:"Gym",v}],
    stretchRoutines:[{id:"s",name:"Desk",v}],exerciseNotes:{Curl:String(v),Press:"keep"},plateInventory:{10:v,20:v}});
  for (const action of ["start","theme","edit"]) {
    const {snapshot,offline,reload} = await setup(library(2));
    snapshot(library(1));
    const tab = await offline();
    if (action==="start") await tab.startSwipe(sequence(["E04"]),5);
    if (action==="theme") await tab.save({prefs:{theme:"dark"}});
    if (action==="edit") {
      await tab.editPref("exerciseNotes",()=>({Curl:"1",Row:"new"}));
      await tab.editPref("plateInventory",p=>({...p,20:3}),20);
    }
    const expected = library(2);
    if (action==="edit") {
      expected.exerciseNotes = {Curl:"2",Row:"new"};
      expected.plateInventory[20] = 3;
    }
    for (let pass=0;pass<2;pass++) {
      const {state} = await reload();
      for (const [key,value] of Object.entries(expected)) assert.deepEqual(state[key],value,key);
    }
  }
});

test("RT1-5 a primary inventory reset keeps standard plates except for the one edited offline",async()=>{
  const {snapshot,offline,reload} = await setup({plateInventory:null});
  snapshot({plateInventory:{10:2,20:3}});
  await (await offline()).editPref("plateInventory",p=>({...p,20:4}),20);
  const inventory = (await reload()).state.plateInventory;
  assert.deepEqual([inventory[10],inventory[20],inventory[25],inventory[.5]],[99,4,99,0]);
});

test("RT1-6 mixed Lift journals retain both edits and both deletions through an upgrade write",async()=>{
  for (const legacy of [false,true]) for (const editAgain of [false,true]) {
    const routine = id=>({id,name:id}), custom = exercise=>({exercise});
    const {snapshot,offline,reload,env} = await setup({routines:["a","b","c","d"].map(routine),custom:["X","Y"].map(custom)});
    snapshot({fallbackDirty:true,fallbackEdits:{legacy,routines:["a","c"],custom:["x"]},
      customEdits:["Y"],routineEdits:["b"],routineDeleted:["d"],
      routines:[{id:"a",name:"First"},{id:"b",name:"Second"}],
      custom:[{exercise:"X",rest:10},{exercise:"Y",rest:20}]});
    if (editAgain) {
      const tab = await offline();
      await tab.editPref("routines",list=>list.concat(routine("e")));
      await tab.editPref("custom",list=>list.concat(custom("Z")));
      assert.ok(JSON.parse(env.storage.getItem(fallback)).routineDeleted.includes("c"));
    }
    const {state} = await reload();
    assert.deepEqual(state.routines.map(r=>r.name),editAgain ? ["First","Second","e"] : ["First","Second"]);
    assert.deepEqual(state.custom.map(c=>c.rest),editAgain ? [10,20,undefined] : [10,20]);
  }
});

test("RT1-7 different stale tabs finish exactly once, with day advancement only for the daily program",async()=>{
  for (const swipe of [false,true]) {
    const {a,b,db,reload} = await setup();
    if (swipe) for (const app of [a,b]) await app.startSwipe(sequence(["E04","E01"]),5);
    const count = a.activeSession().moves.length;
    b.todayActions.move(count-1);
    await b.save();
    for (let i=0;i<count-1;i++) await a.todayActions.done();
    assert.ok(!b.activeSession().checked.some(Boolean));
    await b.todayActions.done();
    assert.ok(b.practice.completed);
    await assert.rejects(a.todayActions.done(),{name:"AbortError"});
    const saved = await db.read();
    assert.equal(saved.events.filter(e=>e.k==="move").length,count);
    assert.equal(saved.events.filter(e=>e.k==="session").length,1);
    assert.equal(saved.currentDay,swipe ? 1 : 2);
    if (swipe) assert.equal((await reload()).activeSession().complete,true);
  }
});

test("RT1-8 partial offline Swipe or explicit clear replaces old primary Swipe on both reloads",async()=>{
  for (const clear of [false,true]) {
    const {a,snapshot,offline,reload} = await setup();
    await a.startSwipe(sequence(["U03"]),5);
    snapshot();
    const tab = await offline();
    if (clear) await tab.save({prefs:{swipeSession:null}});
    else {
      await tab.startSwipe(sequence(["E04","E01"]),5);
      await tab.todayActions.done();
    }
    for (let pass=0;pass<2;pass++) {
      const app = await reload();
      assert.equal(app.state.swipeEdited,undefined);
      if (clear) assert.equal(app.state.swipeSession,null);
      else {
        assert.equal(app.activeSession().key,"swipe-E04E01");
        assert.deepEqual(app.activeSession().checked,[true,false]);
        assert.equal(app.activeSession().move.id,"E01");
      }
    }
  }
});

test("RT1-9 offline stretch removal and edit with a new ID never resurrect the prior routine",async()=>{
  for (const action of ["delete","edit"]) {
    const old = {id:"old",name:"Desk",moves:[{id:"E04",hold:30,sets:1,rest:0}]};
    const {snapshot,offline,reload} = await setup({stretchRoutines:[old,{...old,id:"keep",name:"Other"}]});
    snapshot({stretchRoutines:[old]});
    const tab = await offline();
    const find = tab.document.querySelector.bind(tab.document);
    tab.document.querySelector = s=>s==="input:invalid" ? null : s==="#stretchName" ? {value:"Updated"} : find(s);
    tab.stretchActions.editStretch(old.id);
    if (action==="delete") await tab.stretchActions.deleteStretch("yes");
    else await tab.stretchActions.saveStretch();
    for (let pass=0;pass<2;pass++) assert.deepEqual((await reload()).state.stretchRoutines.map(r=>r.name),
      action==="delete" ? ["Other"] : ["Other","Updated"]);
  }
});

test("RT1-10 sibling midnight refresh clears replay counters before rollover can return early",async()=>{
  const {a,b} = await setup({lastDate:offsetDay(date,-1)});
  b.replayRound["swipe-E04"] = 3;
  b.practice.completed = {id:"swipe",date:b.state.lastDate};
  a.rollover();
  await a.save();
  await b.refreshDurable();
  b.rollover();
  assert.deepEqual(b.replayRound,{});
  assert.equal(b.practice.completed,null);
  await b.startSwipe(sequence(["E04"]),5);
  assert.equal(b.activeSession().key,"swipe-E04");
});

test("RT1-11 corrupt local Swipe rounds and invalid move lists cannot crash Today or invent keys",async()=>{
  const swipe = {baseKey:"swipe-E04",date,moves:sequence(["E04"])};
  for (const round of [{toString:5},-1,1.5,100,"2",99]) {
    const {reload} = await setup({swipeSession:{...swipe,round}});
    const app = await reload();
    assert.equal(app.activeSession().key,round===99 ? "swipe-E04-r99" : "swipe-E04");
    app.state.swipeSession.round = {toString:5};
    assert.doesNotThrow(()=>app.todayView());
    assert.equal(app.activeSession().key,"swipe-E04");
  }
  for (const patch of [{moves:{}},{moves:[null]},{moves:[{id:"constructor"}]},{baseKey:{}},{date:1}]) {
    const {reload} = await setup({swipeSession:{...swipe,...patch}});
    assert.equal((await reload()).state.swipeSession,null);
  }
});

function delayedClient() {
  const entered = Promise.withResolvers(), release = Promise.withResolvers();
  const app = client({realSheets:true,initial:seed(),commit:async()=>{
    entered.resolve();
    await release.promise;
  }});
  show(app);
  const doc = app.document;
  const title = {insertAdjacentHTML(){}}, root = {firstElementChild:{},lastElementChild:{},querySelector:()=>null};
  const card = {querySelector:()=>null}, meter = {style:{}}, toast = {hidden:true};
  root.querySelector = sel=>sel===".swipeCard" ? card : sel===".swipeMeter div" ? meter : null;
  Object.assign(doc,{open:false,showModal(){this.open=true;},close(){this.open=false;},contains:()=>true,
    activeElement:{matches:()=>false,closest:()=>null},
    classList:{toggle(){},remove(){},add(){}},
    querySelector(s) {
      if (s==="#toast") return toast;
      if (s==="#rest") return {children:[]};
      if (s==="#sheetTitle") return title;
      if (s===".swipeBuilder") return this.innerHTML?.includes("swipeBuilder") ? root : null;
      if (s==="main" || s==="#stretchRows" || s==="#stretchChoices") return root;
      return null;
    }});
  doc.body.append = ()=>{};
  return {app,doc,entered:entered.promise,release:release.resolve};
}

test("RT2-1 opening Swipe cancels a pending Auto even when the builder closes before storage resolves",async()=>{
  for (const close of [false,true]) {
    const {app,doc,entered,release} = delayedClient();
    const starting = app.autoActions.startAuto();
    await entered;
    app.swipeBuilder();
    assert.ok(doc.open);
    if (close) app.closeSheet();
    release();
    await starting;
    assert.equal(app.auto,null);
    assert.equal(app.live.events.length,0);
  }
});

test("RT2-2 a delayed Swipe start cannot close a replacement editor or take over navigation",async()=>{
  for (const close of [false,true]) {
    const {app,doc,entered,release} = delayedClient();
    app.navigation.page = "Moves";
    app.swipeBuilder();
    const starting = app.startSwipe(sequence(["E04"]),5,true);
    await entered;
    if (close) app.closeSheet();
    app.stretchActions.editStretch();
    doc.value = "Draft";
    release();
    await starting;
    assert.ok(doc.open && doc.innerHTML.includes("stretchName"));
    assert.equal(doc.value,"Draft");
    assert.equal(app.navigation.page,"Moves");
    assert.ok(!app.auto && !app.practice.selection && !app.state.swipeSession);
  }
});

test("RT2-3 a manual hold cancels Auto preparation and active Auto excludes a manual clock",async()=>{
  const {app,entered,release} = delayedClient();
  const starting = app.autoActions.startAuto();
  await entered;
  const hold = app.todayActions.timer("30",{id:"timer"});
  release();
  await Promise.all([starting,hold]);
  assert.ok(app.state.timer && !app.auto);
  await app.autoActions.startAuto();
  assert.ok(app.auto && !app.state.timer);
  await app.todayActions.timer("30",{id:"timer"});
  assert.ok(app.auto && !app.state.timer);
  app.autoActions.exitAuto();
  app.document.hidden = true;
  app.tickTimers();
});

test("RT2-4 completion Undo is dismissed on replay, choose or replacement and restores the captured Swipe",async()=>{
  for (const action of ["replay","choose","replace","undo"]) {
    const {a,b,reload} = await setup();
    await a.startSwipe(sequence(["E04"]),5);
    await a.todayActions.done();
    const toast = {hidden:false}, find = a.document.querySelector.bind(a.document);
    a.document.querySelector = s=>s==="#toast" ? toast : find(s);
    const undo = a.ui.undo;
    if (action==="replay") await a.todayActions.replayDay();
    if (action==="choose") a.todayActions.choose("lb");
    if (action==="replace") {
      await b.startSwipe(sequence(["U03"]),5);
      await a.refreshDurable();
    }
    if (action==="undo") {
      a.state.swipeSession = null;
      a.replayRound["swipe-E04"] = 1;
      await undo();
      for (const app of [a,await reload()]) {
        assert.equal(app.activeSession().key,"swipe-E04");
        assert.deepEqual(app.activeSession().checked,[false]);
      }
    }
    assert.equal(toast.hidden,true);
  }
});

test("RT2-5 holding Enter or Space cannot activate a newly focused builder button",()=>{
  const {app,doc} = delayedClient();
  app.swipeBuilder();
  for (const key of ["Enter"," "]) for (const repeat of [true,false]) {
    let blocked = false;
    const target = {matches:()=>false,closest:s=>s.includes("pick")};
    doc.onkeydown({key,repeat,target,preventDefault(){blocked=true;}});
    assert.equal(blocked,repeat);
  }
});

test("RT2-6 bottom tab taps cannot fall through a dismissed Swipe sheet, keyboard navigation still works",()=>{
  const {app,doc} = delayedClient();
  app.swipeBuilder();
  app.closeSheet();
  const button = {dataset:{action:"nav",value:"Lift"},closest:()=>true};
  const click = detail=>doc.dispatchEvent({type:"click",detail,target:{closest:()=>button}});
  click(1);
  assert.equal(app.navigation.page,"Today");
  click(0);
  assert.equal(app.navigation.page,"Lift");
});

test("RT2-7 a 100-move Agent session keeps each segment independently selectable",async()=>{
  const app = client();
  app.document.value = JSON.stringify({schema:"goodstretch.routine.v1",name:"Long",moves:Array.from({length:100},()=>({id:"E04"}))});
  app.stretchActions.previewRoutine();
  await app.stretchActions.acceptRoutine();
  assert.equal(app.todayView().match(/data-action="move"/g).length,100);
  app.todayActions.move(99);
  assert.equal(app.activeSession().index,99);
});
