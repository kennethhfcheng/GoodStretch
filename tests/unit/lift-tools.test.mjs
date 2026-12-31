import test from "node:test";
import assert from "node:assert/strict";
import { client, lift } from "./_harness.mjs";
import * as rules from "../../web/src/core/rules.js";
import * as tools from "../../web/src/core/lift-tools.js";

test("Backdated drafts remain isolated and replacements persist tombstone + set + log in a single commit", async () => {
  const commits = [], rest = {endsAt:Date.now()+60000};
  const app = client({initial:{rest},commit:async (_,changes)=>commits.push(structuredClone(changes))});
  const a = app.liftActions;
  const day = rules.offsetDay(rules.localDay(),-3);
  a.goDay(day); await a.addLift("Back Squat");
  Object.assign(app.draft(),{weight:"95",reps:"5",notes:"prior"});
  a.liftDay("1"); await a.addLift("Back Squat");
  assert.equal(app.draft().weight,"");
  a.step("weight:1");
  a.goDay(day); a.openExercise("Back Squat");
  assert.equal(app.draft().weight,"95");
  await a.commitSet();
  const old = app.live.sets[0];
  assert.equal(old.date,day);
  assert.equal(app.draft().weight,95);
  assert.equal(app.draft().reps,5);
  await a.commitSet();
  const second = app.live.sets[1];
  a.editSet(old.id);
  a.step("weight:1");
  await new Promise(resolve=>setImmediate(resolve));
  const before = commits.length;
  await a.commitSet();
  const change = commits.at(-1), fresh = change.sets[0];
  assert.equal(commits.length,before+1);
  assert.deepEqual(change.events.map(e=>[e.k,e.ref]),[["delete",old.id],["set",fresh.id]]);
  assert.equal(change.events[1].id,"log:"+fresh.id);
  for (const k of ["date","order","exercise","category"]) assert.equal(fresh[k],old[k]);
  assert.equal(fresh.weightKg,97.5);
  assert.notEqual(fresh.id,old.id);
  assert.deepEqual(app.live.sets.map(s=>s.id),[fresh.id,second.id]);
  a.editSet(fresh.id); await a.deleteSet();
  assert.deepEqual(app.live.sets,[second]);
  assert.equal(app.state.rest,rest);
  a.liftDay("1"); a.openExercise("Back Squat");
  assert.equal(app.draft().weight,2.5);
  a.liftDay("1"); a.openExercise("Back Squat");
  assert.equal(app.draft().weight,95);
});
test("Failed historical edit does not remove its source or create phantom events",async () => {
  const old = lift("Back Squat");
  const app = client({initial:{sets:[old]},commit:async()=>{throw Error("quota");}});
  await assert.rejects(app.replaceSet(old,{reps:7}),/quota/);
  assert.deepEqual(app.live.sets,[old]);
  assert.deepEqual(app.state.events,[]);
});
test("Cardio time, distance, calories, pace and missing data remain distinct", () => {
  const app=client();
  const row=app.cardioFields({distance:"2000",distanceUnit:"m",time:"",calories:""});
  assert.equal(row.seconds,0);
  assert.equal(app.cardioPace({...row,exercise:"Rowing / Erg"}),"");
  assert.equal(app.cardioPace({...row,exercise:"Rowing / Erg",seconds:480}),"2:00/500m");
  const run=app.cardioFields({distance:"5,0",distanceUnit:"km",time:"25:00",calories:"200"});
  assert.equal(app.cardioPace({...run,exercise:"Running"}),"5:00/km");
  assert.equal(app.metricValue([row,run],"Distance"),7);
  assert.equal(app.metricValue([row],"Calories"),null);
  assert.equal(app.metricValue([run],"Calories"),200);
  assert.equal(app.cardioFields({time:"1:02:03"}).seconds,3723);
  for (const d of [{time:"1:60"},{distance:-1},{time:"10",calories:"-1"},{calories:10},{}])
    assert.throws(()=>app.cardioFields(d));
});
test("Body metrics, paired timestamp, deltas, append-only undo and graph history",async () => {
  const app=client();
  const first=app.metricEvents(74,15.6), second=app.metricEvents(72.6,15.2);
  for(const e of first) e.ts="2026-01-01T00:00:00Z";
  await app.record(first); await app.record(second);
  assert.equal(second[0].ts,second[1].ts);
  assert.equal(rules.bodyHistory(app.state.events)[0].delta,-1.4);
  assert.equal(rules.bodyHistory(app.state.events,"bodyfat")[0].delta,-.4);
  await app.undoRecords(second);
  assert.equal(rules.bodyHistory(app.state.events)[0].delta,null);
  for (const pair of [[0,null],[-1,40],[80,101],[80,-1]]) assert.throws(()=>app.metricEvents(...pair));
});

test("Reopened cardio draft never fabricates calories from a previous workout",()=>{
  const day=rules.offsetDay(rules.localDay(),-1);
  const prior={id:"row",date:day,exercise:"Rowing / Erg",seconds:400,distance:1500,distanceUnit:"m",calories:100};
  const app=client({initial:{sets:[prior]}});
  app.liftActions.openExercise(prior.exercise);
  assert.equal(app.draft().calories,"");
  app.liftActions.historyDay(day);
  app.liftActions.editSet(prior.id);
  assert.equal(app.draft().calories,100);
});

test("v4 plate pairs, attainable ramp and Brzycki percentages",()=>{
  const {solvePlates,buildWarmupRamp,buildRepMaxTable}=tools;
  const p=solvePlates(61,{available:[[15,1],[10,2]]});
  assert.equal(p.achievableKg,60);
  assert.equal(p.remainderKg,1);
  assert.deepEqual(p.perSide.map(x=>[x.kg,x.count]),[[10,2]]);
  assert.equal(solvePlates(0).achievableKg,20);
  assert.throws(()=>solvePlates(-5),RangeError);
  const ramp=buildWarmupRamp(160,5,{barKg:15});
  assert.equal(ramp[0].weightKg,15);
  assert.ok(ramp.every((s,i)=>s.warmup && s.weightKg<160 && (!i || s.weightKg>ramp[i-1].weightKg)));
  assert.deepEqual(buildWarmupRamp(15),[]);
  const table=buildRepMaxTable(100);
  assert.equal(table.reps.length,12);
  assert.equal(table.reps[0].kg,100);
  assert.equal(table.reps.at(-1).kg,69.4);
  assert.equal(table.percentages.find(p=>p.percent===85).kg,85);
});
test("v4 chart buckets preserve extrema, endpoints and bounded SVG curves",()=>{
  const rows=Array.from({length:500},(_,i)=>[i,i===281 ? 5000 : i===72 ? -500 : i]);
  const sample=tools.downsampleSeries(rows,48);
  assert.ok(sample.length<=48);
  for (const i of [0,72,281,499]) assert.ok(sample.includes(rows[i]));
  const path=tools.smoothSvgPath([[0,-10],[1,100],[1,25],[2,20]],0,40);
  assert.match(path,/^M0 0 C/);
  assert.doesNotMatch(path,/NaN|Infinity/);
  assert.ok(path.match(/-?[\d.]+/g).map(Number).every(n=>n>=0 && n<=40));
  assert.equal(tools.formatShortDate("2026-12-23"),"Dec 23");
});

test("v4 supersets reorder, auto-cycle and rest only after the last member",async()=>{
  const app=client({initial:{warmupRest:15}}), a=app.liftActions;
  await a.template(0);
  const [first,second,third]=app.dayNames();
  a.openExercise(second); await a.reorder(-1);
  assert.deepEqual(app.dayNames(),[second,first,third]);
  a.openExercise(first); await a.superset(third);
  assert.equal(app.groupFor(first).label,"A1 · ");
  a.openExercise(first);
  Object.assign(app.draft(),{weight:100,reps:5,notes:"private"});
  await a.logWarmup("20:10");
  assert.equal(app.live.sets[0].warmup,true);
  assert.equal(app.draft().weight,100);
  assert.ok(Math.abs(app.state.rest.endsAt-Date.now()-15000)<1000);
  await a.commitSet();
  assert.equal(app.state.rest,null);
  assert.match(app.liftView(),/A2 · Bulgarian/);
  Object.assign(app.draft(),{weight:30,reps:8});
  await a.commitSet();
  assert.ok(app.state.rest.endsAt>Date.now());
  assert.match(app.liftView(),/A1 · Back Squat/);
  assert.doesNotMatch(app.workoutStats().join(" "),/private/);
});

test("P1-12 same-day readings scrub chronologically across the six-month chart",()=>{
  const app=client(), d=rules.localDay();
  const html=app.graph([[d,72.6,d+"T10:00Z"],[d,74,d+"T08:00Z"]],"6m");
  const points=[...html.matchAll(/data-action="point" data-value="([^"]+)"[^>]*>\s*<circle cx="([\d.]+)"/g)];
  const scrub=f=>points.reduce((a,b)=>Math.abs(+a[2]-320*f)<Math.abs(+b[2]-320*f) ? a : b)[1];
  assert.ok(+points[0][2]<+points[1][2]);
  assert.match(scrub(.21),/74 kgs/);
  assert.match(scrub(.95),/72.6 kgs/);
});
test("P1-13 blank strength weight focuses the input and never saves or starts rest, explicit zero works",async()=>{
  const app=client();
  app.liftActions.openExercise("Back Squat");
  let focused=false;
  app.document.focus=()=>{focused=true;};
  Object.assign(app.draft(),{weight:"  ",reps:5});
  await assert.rejects(app.liftActions.commitSet(),/Enter weight \(or 0 for bodyweight\)/);
  assert.ok(focused);
  assert.equal(app.state.sets.length,0);
  assert.ok(!app.state.rest);
  Object.assign(app.draft(),{weight:"0"});
  await app.liftActions.commitSet();
  assert.equal(app.state.sets[0].weightKg,0);
});

test("same-name routine updates preserve identity, position and JSON restore compatibility",async()=>{
  const app=client();
  await app.liftActions.addLift("Back Squat");
  await app.saveRoutine(" Lower ");
  const id=app.state.routines[0].id;
  assert.ok(id);
  await app.saveRoutine("Other");
  app.state.routines.push({name:" LOWER ",names:["Plank"]});
  await app.liftActions.addLift("Deadlift");
  await app.saveRoutine("lower");
  const saved=app.state;
  assert.equal(saved.routines.length,2);
  assert.deepEqual(saved.routines[0],{id,name:"lower",names:["Back Squat","Deadlift"]});
  assert.equal(saved.routines[1].name,"Other");
});

test("V4A7 warmup updates and deletion preserve the saved working weight, reps and notes",async()=>{
  const app=client(), a=app.liftActions;
  await a.addLift("Back Squat");
  Object.assign(app.draft(),{weight:105,reps:8,notes:"first work set"});
  await a.logWarmup("20:10");
  const working=structuredClone(app.draft());
  a.editSet(app.live.sets[0].id);
  a.step("reps:1");
  await a.commitSet();
  assert.deepEqual(app.draft(),working);
  a.editSet(app.live.sets[0].id);
  await a.deleteSet();
  assert.deepEqual(app.draft(),working);
  await a.commitSet();
  assert.equal(app.live.sets[0].weightKg,105);
  assert.equal(app.live.sets[0].notes,working.notes);
});

test("ISS-22 strength, plates and ramp share the same finite kilogram limit",async()=>{
  const app = client({initial:{lang:"zh-Hant"}});
  await app.liftActions.addLift("Back Squat");
  for (const weight of [-1,10001,"NaN",Infinity]) {
    Object.assign(app.draft(),{weight,reps:5});
    for (const fn of [()=>app.strengthFields(app.draft()),app.liftActions.ramp,app.liftActions.plates])
      assert.throws(fn,/請輸入 0–10000 公斤/);
    await assert.rejects(app.liftActions.commitSet(),/請輸入 0–10000 公斤/);
  }
  assert.equal(app.live.sets.length,0);
  assert.equal(app.strengthFields({weight:10000,reps:1}).weightKg,10000);
  app.state.weightUnit = "lbs";
  assert.throws(()=>app.strengthFields({weight:23000,reps:1}),/公斤/);
});

test("V4A9 zero-bar warmups never repeat a rounded fallback load",()=>{
  assert.deepEqual(tools.buildWarmupRamp(5,5,{barKg:0}).map(s=>s.weightKg),[2.5]);
  for(let work=1;work<40;work++) {
    const loads=tools.buildWarmupRamp(work,5,{barKg:0}).map(s=>s.weightKg);
    assert.ok(loads.every((kg,i)=>kg<work && kg>(loads[i-1] || 0)));
  }
});
