import test from "node:test";
import assert from "node:assert/strict";
import { client, lift, tabs } from "./_harness.mjs";
import { data } from "./_fixtures.mjs";
import { parseBackup, serializeBackup } from "../../web/src/core/backup.js";
import { prescription } from "../../web/src/core/prescription.js";
import { generateRoutine, stretchSeconds, timedMove, validMove } from "../../web/src/core/stretch-builder.js";
import { localDay } from "../../web/src/core/rules.js";

const move={id:"E06",sets:2,hold:5,rest:0};
const routine={id:"r",name:"Hips & legs",moves:[move]};
const initial={currentDay:7,stretchRoutines:[routine],voiceGuidance:false,zenMusic:false};
const custom="custom:r";
const restore=state=>parseBackup(serializeBackup(state)).state;

test("All builder combinations are repeatable, distinct, within budget, sensitive to check-ins and gentle mode",()=>{
  for (const id of Object.keys(data.exercises)) assert.ok(validMove({...move,id}));
  for (const area of ["full","desk","hips","back"]) for (const minutes of [5,10,15,20])
    for (const sensitivity of ["standard","flexion","extension"]) for (const gentleMode of [true,false]) {
      const opts={sensitivity,gentleMode}, moves=generateRoutine(area,minutes,opts);
      assert.deepEqual(generateRoutine(area,minutes,opts),moves);
      assert.ok(moves.every(validMove));
      assert.equal(new Set(moves.map(m=>m.id)).size,moves.length);
      assert.ok(stretchSeconds(moves)<=minutes*60 && stretchSeconds(moves)>minutes*60-20);
      if (sensitivity==="flexion") assert.ok(!moves.some(m=>m.id==="E03"));
      if (sensitivity==="extension") assert.ok(!moves.some(m=>["E04","U02","E10"].includes(m.id)));
      if (gentleMode) assert.ok(moves.every(m=>m.hold<=30 && m.sets<=4 && m.rest>=30));
    }
  assert.ok(!generateRoutine("back",20,{latestAssessment:{trigger:"flexion"}}).some(m=>m.id==="E03"));
});

test("Manual custom completion records actual prescribed seconds and replays without advancing the daily program",async()=>{
  const app=client({initial:{...initial}});
  app.sheetActions.sessions();
  assert.match(app.ui.sheet.html,/Build by Time &amp; Area.*Create routine.*custom:r.*Hips &amp; legs/s);
  app.todayActions.choose(custom);
  assert.match(app.todayView(),/Hips &amp; legs.*2×5s\/side/s);
  await app.todayActions.done();
  assert.equal(app.state.currentDay,7);
  assert.deepEqual(app.live.events.map(e=>[e.k,e.src,e.meta.seconds]),[["move","custom",34],["session","custom",49]]);
  app.todayActions.replayDay();
  assert.equal(app.activeSession().complete,false);
  await app.todayActions.done();
  assert.equal(app.state.currentDay,7);
  assert.equal(app.live.events.length,4);
});

test("Transient generated sessions run without saving and custom Auto honors sides, zero rest and completion",async()=>{
  const app=client({initial:{...initial}});
  const nodes={"#area":{value:"desk"},"#minutes":{value:"5"},"#previewStretch":{},"#toast":{}};
  const find=app.document.querySelector.bind(app.document);
  app.document.querySelector=sel=>nodes[sel] || find(sel);
  app.stretchActions.buildStretch();
  assert.match(nodes["#previewStretch"].innerHTML,/moves · ~5 min.*Start Now.*Save as Routine/s);
  app.stretchActions.startStretch();
  assert.equal(app.activeSession().src,"custom");
  assert.equal(app.state.stretchRoutines.length,1);
  app.document.hidden=false;
  await app.autoActions.startAuto();
  assert.equal(app.auto.code,"U04");
  app.autoActions.exitAuto();
  await app.todayActions.done();
  assert.equal(app.live.events[0].src,"custom");
  app.todayActions.choose(custom);
  await app.autoActions.startAuto();
  assert.equal(prescription(timedMove(move)).restSec,0);
  const seen=[];
  while (app.auto && seen.length<10) {
    const a=app.auto;
    seen.push([a.phase,a.set,a.side,a.seconds]);
    a.deadline=0;
    app.syncAuto();
    await new Promise(resolve=>setImmediate(resolve));
  }
  assert.deepEqual(seen,[["ready",1,"L",15],["active",1,"L",5],["switch",1,"R",7],["active",1,"R",5],
    ["active",2,"L",5],["switch",2,"R",7],["active",2,"R",5]]);
  assert.equal(app.live.events.filter(e=>e.k==="session" && e.src==="custom").length,1);
  assert.equal(app.state.currentDay,7);
});

test("Stale custom selections cannot override safety, tracking-only, pause or shorter check-in guidance",async()=>{
  for (const flags of [{storageSafetyHold:true},{safetyAck:{version:1,mode:"tracking_only",ts:1}},
    ...[{redFlags:true},{backPain:4},{morningStiffness:3}].map(a=>({assessments:[{...a,id:"a",date:localDay(),scale:5}]}))]) {
    const app=client({initial:{...initial,...flags}});
    app.todayActions.choose(custom);
    assert.equal(app.canChooseSessions(),false);
    assert.notEqual(app.activeSession().src,"custom");
    assert.doesNotMatch(app.todayView(),/Hips &amp; legs/);
  }
  const {a,b}=await tabs();
  a.state.safetyAck={version:1,mode:"full",ts:1};
  a.state.stretchRoutines=[routine];
  a.todayActions.choose(custom);
  await b.record([{id:"s",ref:"s",date:localDay(),k:"assess",meta:{id:"s",date:localDay(),scale:5,backPain:3}}]);
  await assert.rejects(a.todayActions.done(),{name:"SafetyAlert"});
});

test("Backup round-trip validates IDs, bounds, notes, plates, RPE, tags and nested forbidden keys",()=>{
  const sets=[{...lift("Squat"),tag:"dropset",rpe:7.5}];
  const prefs={...initial,exerciseNotes:{Squat:"Seat 4"},plateInventory:{20:2,10:0,0.5:1},sets};
  const copy=restore(prefs);
  for (const key of ["exerciseNotes","plateInventory","stretchRoutines","sets"]) assert.deepEqual(copy[key],prefs[key]);
  assert.deepEqual(restore({}).stretchRoutines,[]);
  for (const m of [{id:"E13"},{id:"constructor"},{hold:4},{hold:301},{rest:-1},{rest:181},{sets:0},{sets:6},{sets:2.5},{hold:"30"}])
    assert.throws(()=>restore({stretchRoutines:[{...routine,moves:[{...move,...m}]}]}));
  for (const stretchRoutines of [null,[routine,routine],[{...routine,name:" "}],[{...routine,moves:[]}],[{...routine,id:"__proto__"}]])
    assert.throws(()=>restore({stretchRoutines}));
  for (const exerciseNotes of [[],{X:"a".repeat(501)},{X:9},JSON.parse('{"__proto__":"bad"}')]) assert.throws(()=>restore({exerciseNotes}));
  for (const plateInventory of [{20:-1},{20:1.5},{20:100},{4:2},[]]) assert.throws(()=>restore({plateInventory}));
  for (const bad of [{rpe:5},{rpe:10.5},{rpe:6.3},{tag:"other"},{warmup:true}])
    assert.throws(()=>restore({sets:[{...sets[0],...bad}]}));
});

test("Lift persists pinned notes separately, working tags and RPE survive edits and clear independently",async()=>{
  const app=client();
  app.liftActions.liftDay(-1);
  app.liftActions.openExercise("Back Squat");
  app.document.value="Seat <4>";
  await app.liftActions.pin();
  assert.match(app.liftView(),/Seat &lt;4&gt;.*8 \(RIR 2\)/s);
  const set=(lift,value)=>app.readLiftField({dataset:{lift},value});
  set("weight","80"); set("reps","5"); set("rpe","8.5"); set("notes","slow");
  app.liftActions.warmup();
  app.liftActions.warmup("failure");
  assert.equal(app.draft().warmup,false);
  await app.liftActions.commitSet();
  assert.match(app.liftView(),/Fail · RPE 8.5.*slow/s);
  const saved=()=>app.live.sets[0];
  app.liftActions.editSet(saved().id);
  assert.equal(app.draft().tag,"failure");
  set("reps","6");
  await app.liftActions.commitSet();
  assert.equal(saved().rpe,8.5);
  assert.equal(saved().tag,"failure");
  assert.equal(saved().notes,"slow");
  app.liftActions.editSet(saved().id);
  app.liftActions.warmup();
  set("rpe","");
  await app.liftActions.commitSet();
  assert.ok(saved().warmup && !saved().tag && !saved().rpe);
  assert.equal(app.state.exerciseNotes["Back Squat"],"Seat <4>");
});

test("Lift aliases, category filters, recency, bilingual Moves search and plate limits",()=>{
  const app=client({initial:{plateInventory:{10:1},sets:[{...lift("Deadlift"),date:localDay()}]}});
  assert.match(app.liftPicker(),/^<button[^>]*data-value="Deadlift"/);
  for (const [q,name] of [["rdl","Romanian"],["ohp","Overhead"],["bp","Bench Press"],["sq","Squat"],["chinup","Pull-Up"],["bb row","Barbell Row"]])
    assert.ok(app.liftPicker(q).includes(name));
  assert.doesNotMatch(app.liftPicker("bp","Legs"),/Bench Press/);
  for (const term of ["pigeon","90/90","hip flexor","thoracic","hamstring","glute","calf","neck","shoulder"]) assert.match(app.moveRows(term),/moveCard/);
  assert.match(app.liftView(),/Closest loadable.*40 kg/s);
  app.liftActions.openExercise("Deadlift");
  app.liftActions.plates();
  assert.match(app.ui.sheet.html,/Closest loadable.*40 kg/s);
  app.liftActions.ramp();
  assert.match(app.ui.sheet.html,/20:10.*40:5/s);
  assert.doesNotMatch(app.ui.sheet.html,/60:|80:/);
});
