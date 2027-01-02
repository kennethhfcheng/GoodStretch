import test from "node:test";
import assert from "node:assert/strict";
import { client, memoryIDB, openTab, recoveryStorage } from "./_harness.mjs";
import { aggregateDays, localDay, offsetDay } from "../../web/src/core/rules.js";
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
      assert.ok(JSON.parse(env.storage.getItem(fallback)).routineDeleted.includes("id:c"));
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

test("V-1 Auto rechecks flexion between Knee Hug sets with or without a rest",async()=>{
  for (const rest of [0,5]) {
    const moves = ["E04","E03"].map((id,i)=>({id,hold:10,sets:i+1,rest}));
    const {a,b,db} = await setup({stretchRoutines:[{id:"two",name:"Two",moves}]});
    show(b);
    b.todayActions.choose("custom:two");
    await b.autoActions.startAuto();
    try {
      for (let i=0;i<3;i++) await b.autoActions.skipAuto();
      assert.deepEqual([b.auto.code,b.auto.phase,b.auto.set],["E03","active",1]);
      await a.save({prefs:{sensitivity:"flexion"}});
      b.auto.deadline = 0;
      b.syncAuto();
      if (rest) {
        assert.equal(b.auto.phase,"rest");
        b.auto.deadline = 0;
        b.syncAuto();
      }
      for (let i=0;i<12 && b.auto;i++) {
        assert.notEqual(b.auto.set,2);
        await settle();
      }
      assert.equal(b.auto,null);
      assert.equal(b.state.sensitivity,"flexion");
      assert.equal((await db.read()).events.length,0);
    } finally { b.autoActions.exitAuto(); }
  }
});

async function offlineWelcome({a,env:{storage},snapshot,offline}) {
  const prior = {id:"yesterday",date:offsetDay(date,-1),ts:Date.now()-86400000,scale:5,trigger:"flexion",backPain:1};
  await a.record([{id:"old",date:prior.date,k:"assess",src:"lb",ref:prior.id,meta:prior}]);
  const stripped = value => JSON.parse(JSON.stringify(value,(key,v)=>key==="trigger" ? undefined : v));
  snapshot(stripped(a.state));
  storage.setItem(marker,JSON.stringify(stripped(JSON.parse(storage.getItem(marker)))));
  const tab = await offline();
  await tab.saveWelcome(1);
  assert.notEqual(tab.context().latestAssessment.id,prior.id);
  return tab;
}

test("V-2 a new offline Welcome ID carries yesterday's lost trigger, explicit check-ins supersede it",async()=>{
  for (const trigger of [undefined,"extension","none"]) {
    const tabs = await setup(), {reload} = tabs;
    const tab = await offlineWelcome(tabs);
    if (trigger) await assess(tab,{trigger,backPain:0,ts:Date.now()+1000});
    for (let pass=0;pass<2;pass++) {
      const app = await reload(), latest = app.context().latestAssessment;
      assert.equal(latest.trigger,trigger ?? "flexion");
      assert.equal(swipeDeck(app.context()).includes("E03"),!!trigger);
      if (!trigger) {
        assert.equal(app.state.safetyReport.trigger,"flexion");
        assert.equal(app.live.today.events.find(e=>e.k==="assess").meta.trigger,"flexion");
        await assert.rejects(app.save({training:true,guided:"standard",e03:true}),{name:"SafetyChanged"});
      }
    }
  }
});

test("V-3 Save & Open rejects every stale Agent preview restriction atomically",async()=>{
  for (const signal of ["flexion","tracking_only",{backPain:4},{redFlags:["weakness"]}]) {
    const {a,b,db} = await setup();
    b.document.value = JSON.stringify({schema:"goodstretch.routine.v1",name:"Desk",moves:[{id:"E03"}]});
    b.stretchActions.previewRoutine();
    if (signal==="flexion") await a.save({prefs:{sensitivity:signal}});
    else if (signal==="tracking_only") await a.settingsActions.setMode(signal);
    else await assess(a,signal);
    await assert.rejects(b.stretchActions.acceptRoutine("save"),{name:signal==="flexion" ? "SafetyChanged" : "SafetyAlert"});
    assert.deepEqual((await db.read()).stretchRoutines,[]);
    assert.equal(b.navigation.page,"Today");
    assert.ok(!b.practice.selection);
    if (signal==="flexion") assert.ok(!b.activeSession().moves.some(m=>m.id==="E03"));
    else assert.ok(b.activeSession().safety);
    assert.doesNotMatch(b.todayView(),/<h2>Knee Hug/);
  }
});

test("V-4 an ID and an ID-less routine name stay independent across clean and mixed journals",async()=>{
  const push = {id:"one",name:"Push",names:["Bench Press"]}, one = {name:"One",names:["Squat"]};
  const edited = {...push,names:["Row"]};
  for (const action of ["theme","swipe","legacy","delete-id","delete-name","edit-name"]) {
    const {snapshot,offline,reload} = await setup({routines:[push,one]});
    let expected = [push,one];
    if (action==="legacy") {
      snapshot({fallbackDirty:true,fallbackEdits:{legacy:true,routines:["one"]},routineEdits:[],
        routines:[edited,{...one,names:["Stale"]}]});
      expected = [edited,one];
    } else {
      snapshot({routines:action==="theme" || action==="swipe" ? [] : expected});
      const tab = await offline();
      if (action==="theme") await tab.save({prefs:{theme:"dark"}});
      else if (action==="swipe") await tab.startSwipe(sequence(["E04"]),5);
      else {
        expected = action==="delete-id" ? [one] : action==="delete-name" ? [push] : [push,{...one,names:["Pull"]}];
        await tab.editPref("routines",()=>expected);
      }
    }
    for (let pass=0;pass<2;pass++) assert.deepEqual((await reload()).state.routines,expected,action);
  }
});

test("V-5 split, concurrent final and offline-only moves earn one session and one daily advance",async()=>{
  for (const swipe of [true,false]) for (const mode of ["split","duplicate","offline"]) {
    const {a,env,snapshot,offline,reload} = await setup();
    if (swipe) await a.startSwipe(sequence(["E04","E01"]),5);
    const {key,moves} = a.activeSession(), count = moves.length;
    for (let i=0;i<count-(mode==="split" ? 2 : 1);i++) await a.todayActions.done();
    snapshot();
    const tab = await offline();
    if (swipe) tab.practice.selection = "swipe";
    if (mode==="split") tab.todayActions.move(count-1);
    if (mode!=="offline") await a.todayActions.done();
    await tab.todayActions.done();
    const pending = env.storage.getItem(fallback);
    for (let pass=0;pass<3;pass++) {
      if (pass===2) env.storage.setItem(fallback,pending);
      const app = await reload(), {state,live} = app;
      const events = state.events.filter(e=>e.meta?.key===key);
      assert.equal(events.filter(e=>e.k==="move").length,count,mode);
      const sessions = events.filter(e=>e.k==="session");
      assert.equal(sessions.length,1,mode);
      assert.equal(sessions[0].ref,swipe ? "swipe" : "lb");
      assert.ok(sessions[0].meta.seconds>0);
      assert.equal(aggregateDays(live.events,[])[date].sessions,1);
      assert.equal(state.currentDay,swipe ? 1 : 2,mode);
      if (swipe) assert.ok(app.activeSession().checked.every(Boolean) && app.activeSession().complete);
      else assert.equal(app.activeSession().completedDay,1);
    }
  }
});

test("V-5 an offline Undo excludes its move from split completion and redo still counts",async()=>{
  const {a,snapshot,offline,reload} = await setup();
  await a.startSwipe(sequence(["E04","E01"]),5);
  snapshot();
  const tab = await offline();
  tab.practice.selection = "swipe";
  tab.todayActions.move(1);
  await tab.todayActions.done();
  await tab.ui.undo();
  await a.todayActions.done();
  let app = await reload();
  assert.deepEqual(app.activeSession().checked,[true,false]);
  assert.ok(!app.activeSession().complete);
  app.todayActions.move(1);
  await app.todayActions.done();
  app = await reload();
  assert.equal(app.live.events.filter(e=>e.k==="session").length,1);
  assert.deepEqual(app.activeSession().checked,[true,true]);
});

test("V-6 stale completion Undo cannot replace a sibling Swipe or a newer round",async()=>{
  for (const replay of [false,true]) {
    const {a,b,reload} = await setup();
    await a.startSwipe(sequence(["E04"]),5);
    await a.todayActions.done();
    const undo = a.ui.undo;
    await b.refreshDurable();
    await b.startSwipe(sequence([replay ? "E04" : "U03"]),5);
    await assert.rejects(undo(),{name:"AbortError"});
    const app = await reload();
    assert.equal(app.activeSession().key,replay ? "swipe-E04-r1" : "swipe-U03");
    assert.equal(app.live.events.filter(e=>e.k==="session").length,1);
  }
});

test("V-6 sibling completion hides move Undo and rejects its callback even before refresh",async()=>{
  for (const swipe of [true,false]) for (const notify of [true,false]) {
    const {a,b,reload} = await setup();
    if (swipe) for (const tab of [a,b]) await tab.startSwipe(sequence(["E04","E01"]),5);
    const total = a.activeSession().moves.length;
    for (let i=0;i<total-1;i++) await a.todayActions.done();
    const undo = a.ui.undo;
    assert.equal(a.ui.toasts.at(-1),"One move left");
    const toast = {hidden:false}, find = a.document.querySelector.bind(a.document);
    a.document.querySelector = s=>s==="#toast" ? toast : find(s);
    b.todayActions.move(total-1);
    await b.todayActions.done();
    if (notify) {
      await a.refreshDurable();
      assert.equal(toast.hidden,true);
    }
    await assert.rejects(undo(),{name:"AbortError"});
    const app = await reload();
    assert.equal(app.live.events.filter(e=>e.k==="move").length,total);
    assert.equal(app.live.events.filter(e=>e.k==="session").length,1);
    assert.equal(app.state.currentDay,swipe ? 1 : 2);
  }
});

test("V-7 cancelling Agent Start Now, Save & Open or Swipe in the DB lock queue preserves durable Swipe",async()=>{
  for (const mode of ["start","save","swipe"]) {
    const {a,env,reload} = await setup();
    await a.startSwipe(sequence(["E04"]),5);
    const entered = Promise.withResolvers(), release = Promise.withResolvers();
    const locks = {async request(name,run) {
      assert.equal(name,"goodstretch_db");
      entered.resolve();
      await release.promise;
      return run();
    }};
    const {app,doc} = delayedClient();
    app.useDb(await client({...env,locks}).openDatabase());
    if (mode==="swipe") app.swipeBuilder();
    else {
      const find = doc.querySelector.bind(doc);
      const input = {value:JSON.stringify({schema:"goodstretch.routine.v1",name:"Desk",moves:[{id:"U03"}]})};
      doc.querySelector = s=>s==="#routineJson" ? input : find(s);
      app.stretchActions.previewRoutine();
    }
    const pending = mode==="swipe" ? app.startSwipe(sequence(["U03"]),5) : app.stretchActions.acceptRoutine(mode);
    await entered.promise;
    doc.dispatchEvent({type:"cancel",preventDefault(){}});
    assert.equal(doc.open,false);
    release.resolve();
    await assert.rejects(pending,{name:"AbortError"});
    const saved = await reload();
    assert.equal(saved.activeSession().key,"swipe-E04");
    assert.deepEqual(saved.state.stretchRoutines,[]);
  }
});

test("V-8 a gesture starting on a segment belongs to the strip, a player swipe still advances",()=>{
  const app = client();
  app.document.classList.remove = ()=>{};
  const swipe = strip=>{
    const target = {closest:s=>s===".player" || strip && s.includes(".segments")};
    app.document.dispatchEvent({type:"touchstart",target,touches:[{clientX:240,clientY:200}]});
    app.document.dispatchEvent({type:"touchend",target,changedTouches:[{clientX:60,clientY:200}]});
  };
  swipe(true);
  assert.equal(app.activeSession().index,0);
  swipe(false);
  assert.equal(app.activeSession().index,1);
});

test("F1 pending overnight Welcome blocks stale E03 Save & Open and Done before recovery",async()=>{
  for (const action of ["save","done"]) {
    const tabs = await setup(), {b,env} = tabs;
    b.document.value = JSON.stringify({schema:"goodstretch.routine.v1",name:"Desk",moves:[{id:"E03"}]});
    b.stretchActions.previewRoutine();
    if (action==="done") {
      await b.stretchActions.acceptRoutine();
      assert.equal(b.activeSession().move.id,"E03");
    }
    const tab = await offlineWelcome(tabs);
    assert.equal(tab.context().latestAssessment.trigger,undefined);
    assert.ok(JSON.parse(env.storage.getItem(fallback)).fallbackDirty);
    await assert.rejects(action==="save" ? b.stretchActions.acceptRoutine("save") : b.todayActions.done(),
      {name:"SafetyChanged"});
    assert.deepEqual(b.state.stretchRoutines,[]);
    assert.ok(!b.live.events.some(e=>e.k==="move" || e.k==="session"));
  }
});

test("F2 primary Undo invalidates a later offline completion but cannot break a pending session",async()=>{
  for (const swipe of [true,false]) for (const mode of ["undo-first","undo-last","legacy","session-total"]) {
    const {a,snapshot,offline,reload,env} = await setup();
    if (swipe) await a.startSwipe(sequence(["E04","E01"]),5);
    const {key,moves} = a.activeSession(), missing = moves.length-2;
    for (let i=0;i<moves.length-1;i++) await a.todayActions.done();
    snapshot();
    const tab = await offline();
    if (swipe) tab.practice.selection = "swipe";
    if (mode!=="undo-last") await a.ui.undo();
    await tab.todayActions.done();
    assert.ok(tab.live.events.some(e=>e.k==="session" && e.meta.key===key));
    if (mode==="undo-last") {
      await assert.rejects(a.ui.undo(),{name:"AbortError"});
      const app = await reload();
      assert.equal(app.live.events.filter(e=>e.k==="session" && e.meta.key===key).length,1);
      assert.equal(app.live.events.filter(e=>e.k==="move" && e.meta.key===key).length,moves.length);
      assert.equal(app.state.currentDay,swipe ? 1 : 2);
      continue;
    }
    // Replay older journal shapes without per-move totals as well.
    if (mode==="legacy" || mode==="session-total") {
      const pending = JSON.parse(env.storage.getItem(fallback));
      for (const e of [...env.indexedDB.stores.get("events").values(),...pending.events]) {
        if (e.k==="move") delete e.meta.total;
        if (mode==="legacy" && e.k==="session") {
          delete e.meta.total;
          if (swipe) e.meta.moves = moves;
        }
      }
      env.storage.setItem(fallback,JSON.stringify(pending));
    }
    for (let pass=0;pass<2;pass++) {
      const app = await reload(), session = app.activeSession();
      assert.equal(app.state.currentDay,1);
      assert.equal(session.key,key);
      assert.deepEqual(session.checked.map(Boolean),moves.map((_,i)=>i!==missing));
      assert.equal(session.complete,false);
      assert.ok(!app.state.events.some(e=>e.k==="session"));
    }
  }
});

test("F3 legacy bare routine deletion falls back to a name only when no ID matches",async()=>{
  const one = {name:"One",names:["Squat"]}, replacement = {id:"new",name:"One",names:["Bench Press"]};
  for (const editAgain of [false,true]) {
    const {snapshot,offline,reload} = await setup({routines:[one]});
    snapshot({fallbackDirty:true,routineDeleted:["one"],routineEdits:["new"],routines:[replacement]});
    const updated = {...replacement,names:["Row"]};
    if (editAgain) await (await offline()).editPref("routines",()=>[updated]);
    for (let pass=0;pass<2;pass++) assert.deepEqual((await reload()).state.routines,[editAgain ? updated : replacement]);
  }
});

test("F4 stale completion Undo respects a cleared Swipe, tracking only and red flags",async()=>{
  for (const action of ["start","save","tracking_only","flag"]) {
    const {a,b,reload} = await setup();
    await a.startSwipe(sequence(["E04"]),5);
    await a.todayActions.done();
    const undo = a.ui.undo;
    if (action==="tracking_only") await b.settingsActions.setMode(action);
    else if (action==="flag") await assess(b,{redFlags:["weakness"]});
    else {
      b.document.value = JSON.stringify({schema:"goodstretch.routine.v1",name:"Desk",moves:[{id:"U03"}]});
      b.stretchActions.previewRoutine();
      await b.stretchActions.acceptRoutine(action==="save" ? "save" : undefined);
    }
    await assert.rejects(undo(),{name:["start","save"].includes(action) ? "AbortError" : "SafetyAlert"});
    const app = await reload();
    assert.equal(app.state.swipeSession,null);
    assert.equal(app.live.events.filter(e=>e.k==="session").length,1);
  }
});

test("S1 migrated v2 checks count toward offline and split daily completions",async()=>{
  for (const gentleMode of [false,true]) for (const split of [false,true]) {
    const key = gentleMode ? "g-1" : "d-1";
    const ids = gentleMode ? ["E01","E02","E03","E04","E05"] : ["E02","E04","E05","E06","E07"];
    const env = {indexedDB:memoryIDB(),storage:recoveryStorage()};
    env.storage.setItem("goodstretch_v2_state",JSON.stringify({gentleMode,checkedMoves:{[key]:ids.slice(0,split ? 4 : 5)}}));
    const primary = client(env);
    await primary.loadStore();
    primary.document.checked = true;
    await primary.settingsActions.setMode("full");
    env.storage.setItem(fallback,JSON.stringify({...primary.state,fallbackDirty:false}));
    const {app:tab} = await openTab({storage:env.storage});
    if (split) {
      await primary.todayActions.done();
      tab.todayActions.move(5);
    }
    assert.equal(tab.activeSession().move.id,"E10");
    await tab.todayActions.done();
    for (let pass=0;pass<2;pass++) {
      const app = client(env);
      await app.loadStore();
      assert.equal(app.live.events.filter(e=>e.k==="session" && e.meta.key===key).length,1);
      assert.equal(app.activeSession().completedDay,1);
      assert.equal(app.state.currentDay,2);
    }
  }
});

test("S1-Undo stale offline move Undo cannot break a recovered daily or Swipe session",async()=>{
  for (const swipe of [false,true]) {
    const env = {indexedDB:memoryIDB(),storage:recoveryStorage()};
    if (!swipe) env.storage.setItem("goodstretch_v2_state",JSON.stringify({
      checkedMoves:{"d-1":["E02","E04","E05","E06"]}
    }));
    const reload = async () => { const app=client(env); await app.loadStore(); return app; };
    const primary = await reload();
    primary.document.checked = true;
    await primary.settingsActions.setMode("full");
    if (swipe) await primary.startSwipe(sequence(["E04","E01"]),5);
    const {key,moves} = primary.activeSession();
    const snapshot = JSON.stringify({...primary.state,fallbackDirty:false});
    env.storage.setItem(fallback,snapshot);
    const {app:tab} = await openTab({storage:env.storage});
    if (swipe) tab.practice.selection = "swipe";
    await primary.todayActions.done();
    tab.todayActions.move(moves.length-1);
    await tab.todayActions.done();
    const last = tab.live.events.find(e=>e.k==="move" && e.meta.key===key);
    assert.equal(last.ref,swipe ? "E01" : "E10");
    for (let pass=0;pass<3;pass++) {
      const app = await reload(), events = app.live.events.filter(e=>e.meta?.key===key);
      assert.deepEqual(events.filter(e=>e.k==="move").map(e=>e.ref).sort(),swipe ? ["E01","E04"] : ["E07","E10"]);
      assert.deepEqual(events.filter(e=>e.k==="session").map(e=>e.ref),[swipe ? "swipe" : "lb"]);
      assert.equal(app.state.currentDay,swipe ? 1 : 2);
      if (swipe) assert.deepEqual(app.activeSession().checked,[true,true]);
      else assert.equal(app.activeSession().completedDay,1);
      if (pass===0) {
        // Swipe Undo requires the same round to still be present offline.
        if (swipe) env.storage.setItem(fallback,snapshot);
        await tab.ui.undo();
        const journal = JSON.parse(env.storage.getItem(fallback));
        assert.deepEqual(journal.events.map(e=>[e.k,e.ref]),[["delete",last.id]]);
      }
    }
  }
});

test("P2-A offline Swipe redo replaces the undone move so a second Undo survives recovery",async()=>{
  const {a,snapshot,offline,reload} = await setup();
  await a.startSwipe(sequence(["E04","E01"]),5);
  snapshot();
  const tab = await offline();
  tab.practice.selection = "swipe";
  await tab.todayActions.done();
  await tab.todayActions.done();
  await tab.ui.undo();
  await tab.todayActions.done();
  const redo = tab.live.events.find(e=>e.k==="move" && e.ref==="E01");
  const recovered = await reload();
  assert.ok(recovered.activeSession().complete);
  assert.deepEqual(recovered.live.events.filter(e=>e.ref==="E01").map(e=>e.id),[redo.id]);
  await tab.ui.undo();
  for (let pass=0;pass<2;pass++) {
    const app = await reload();
    assert.deepEqual(app.live.events.filter(e=>e.k==="move").map(e=>e.ref),["E04"]);
    assert.deepEqual(app.activeSession().checked,[true,false]);
    assert.equal(app.activeSession().complete,false);
  }
});

test("P2-B offline Day 1 completion Undo before or after recovery reopens d-1 on both reloads",async()=>{
  for (const recoverFirst of [false,true]) {
    const {snapshot,offline,reload} = await setup();
    snapshot();
    const tab = await offline();
    const {moves} = tab.activeSession();
    for (let i=0;i<moves.length;i++) await tab.todayActions.done();
    assert.equal(tab.state.currentDay,2);
    if (recoverFirst) assert.equal((await reload()).state.currentDay,2);
    await tab.ui.undo();
    for (let pass=0;pass<2;pass++) {
      const app = await reload();
      assert.equal(app.live.events.some(e=>e.k==="session"),false);
      assert.equal(app.state.currentDay,1);
      assert.equal(app.activeSession().key,"d-1");
      assert.deepEqual(app.activeSession().checked.map(Boolean),moves.map((_,i)=>i<moves.length-1));
    }
  }
});

test("S2 replay and concurrent Push deduplication cannot retarget a routine ID deletion to a name",async()=>{
  const push = {id:"one",name:"Push",names:["Bench Press"]}, one = {name:"One",names:["Squat"]};
  for (const concurrent of [false,true]) {
    const kept = {...push,id:"keep"};
    const routines = concurrent ? [kept,push,one] : [push,one];
    const {a,snapshot,offline,reload,env:{storage}} = await setup({routines,liftQueue:{[date]:["Back Squat"]}});
    snapshot();
    const tab = await offline();
    if (concurrent) await Promise.all([tab.saveRoutine("Push"),a.saveRoutine("Push")]);
    else await tab.editPref("routines",rows=>rows.filter(r=>r.id!=="one"));
    const pending = storage.getItem(fallback);
    for (let pass=0;pass<2;pass++) {
      if (pass) storage.setItem(fallback,pending);
      const {state} = await reload();
      assert.deepEqual(state.routines,concurrent ? [{...kept,names:["Back Squat"]},one] : [one]);
    }
    assert.deepEqual(JSON.parse(pending).routineDeleted,["id:one"]);
  }
});

test("S3 cross-backend completion Undo cannot reverse a newer Swipe or clear in either direction",async t=>{
  const now = Date.now();
  t.mock.method(Date,"now",()=>now);
  for (const offlineFirst of [true,false]) for (const clear of [false,true]) {
    const {a,snapshot,offline,reload} = await setup();
    snapshot();
    const tab = await offline();
    const [first,second] = offlineFirst ? [tab,a] : [a,tab];
    await first.startSwipe(sequence(["E04"]),5);
    await first.todayActions.done();
    const undo = first.ui.undo;
    if (clear) await second.save({prefs:{swipeSession:null}});
    else await second.startSwipe(sequence(["U03"]),5);
    await first.save({prefs:{sensitivity:"standard"}});
    await assert.rejects(undo(),{name:"AbortError"});
    for (let pass=0;pass<2;pass++) {
      const app = await reload();
      if (clear) assert.equal(app.state.swipeSession,null);
      else assert.equal(app.activeSession().key,"swipe-U03");
      assert.equal(app.live.events.filter(e=>e.k==="session" && e.meta.key==="swipe-E04").length,1);
    }
  }
});
