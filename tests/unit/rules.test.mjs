import test from "node:test";
import assert from "node:assert/strict";
import { alertEvent, client, date, lift, plan, session } from "./_harness.mjs";
import { planToday, aggregateDays, dayLevel, computeRunStats, brzycki1RM, computeBests, updateBest } from "../../web/src/core/rules.js";
import * as rules from "../../web/src/core/rules.js";
import * as store from "../../web/src/core/store.js";

test("safety overrides even simultaneous lift triggers", () => {
  const cards = planToday({date,latestAssessment:{redFlags:["weakness"]},sets:[lift("Back Squat")]});
  assert.deepEqual(cards.map(c => c.id),["safety"]);
});
test("working squat, hinge and Zercher select unload and flexion substitutions", () => {
  for (const name of ["Back Squat","Front Squat","Deadlift","Romanian Deadlift"]) {
    assert.equal(plan(name)[0].title,"Post-Leg Day Unload");
    assert.deepEqual(plan(name)[0].moves,["S06","S02","E06","E10","E03","E01"]);
    assert.ok(!plan(name).some(card=>card.id==="bench"));
  }
  assert.deepEqual(planToday({date,sensitivity:"flexion",sets:[lift("Zercher Squat")]})[0].moves,
    ["S06","S02","E06","E10","E01","U03"]);
  assert.equal(planToday({date,sets:[{...lift("Deadlift"),warmup:true}]})[0].id,"lb");
});
test("bench and tennis order, recovery scopes and three-card cap", () => {
  const names = ["Tennis","Bench Press","Deadlift"];
  const cards = planToday({date,sets:names.map(lift),sportPacks:{ski:false,racket:true}});
  assert.deepEqual(cards.map(c => c.id),["squat","bench","tennis"]);
  assert.deepEqual(cards[1].moves,["U01","U03","U02"]);
  assert.deepEqual(cards[2].moves,["U03","E06","E12","E01"]);
  assert.equal(planToday({date,sets:names.map(lift),events:[session("squat")]})[0].id,"bench");
  assert.equal(planToday({date,sets:names.map(lift),events:[session("bench")]})[0].id,"squat");
});
test("gentle thresholds, weekdays and trip phases", () => {
  for (const assessment of [{backPain:5},{morningStiffness:5}])
    assert.equal(planToday({date,assessment})[0].gentle,true);
  const sportPacks = {ski:true,racket:false};
  assert.deepEqual(plan().map(c => c.id),["lb","posture","morning"]);
  assert.deepEqual(planToday({date:"2026-12-26",sportPacks}).map(c => c.id),["lb","ski","morning"]);
  assert.equal(planToday({date,sportPacks,skiDate:"2026-12-30"}).at(-1).phase,"phase2");
  assert.equal(planToday({date,sportPacks,skiDate:date}).at(-1).phase,"apres");
});
test("intensity levels, recovery debt, filtering and append-only undo", () => {
  assert.deepEqual([0,1,2,4,8].map(moves => dayLevel({moves}).level),[0,1,2,3,4]);
  const sets = [lift("Deadlift")];
  const recovered = session("squat");
  assert.equal(aggregateDays([],sets)[date].recoveryDebt,true);
  assert.equal(aggregateDays([recovered],sets,"Lift")[date].recoveryDebt,false);
  assert.equal(aggregateDays([recovered],sets,"Lift")[date].sessions,0);
  assert.equal(aggregateDays([recovered,{k:"delete",ref:"squat"}],sets)[date].recoveryDebt,true);
  assert.equal(aggregateDays([{k:"delete",ref:"Deadlift"}],sets)[date],undefined);
});
test("a single miss survives, a second resets, including gaps without entries", () => {
  const days = {[date]:1,"2026-12-25":1};
  assert.deepEqual(computeRunStats(days),{run:3,misses:1,activeDays:2});
  assert.equal(computeRunStats(days,"2026-12-26").run,4);
  assert.equal(computeRunStats(days,"2026-12-27").run,0);
  assert.equal(computeRunStats({...days,"2026-12-28":1}).run,1);
  assert.equal(computeRunStats({}).run,0);
});
test("Brzycki bounds and live weight, estimate and rep records", () => {
  assert.equal(brzycki1RM(100,1),100);
  assert.equal(brzycki1RM(100,5),112.5);
  assert.equal(brzycki1RM(100,12),144);
  assert.equal(brzycki1RM(100,13),null);
  assert.equal(brzycki1RM(100,5,true),null);
  const s = lift("Deadlift");
  const bests = computeBests([s,{...s,warmup:true,weightKg:200}]);
  assert.deepEqual(bests.Deadlift,{maxKg:100,maxE1rm:112.5,repsByWeight:{100:5}});
  assert.deepEqual(updateBest(bests,s),[]);
  assert.deepEqual(updateBest(bests,{...s,reps:7}),["7RM"]);
});

test("O9/A9 axial recovery is specific and excludes pre-app FitNotes history", () => {
  const squat = lift("Back Squat");
  assert.equal(planToday({date,sets:[squat,lift("Tennis")],events:[session("tennis")]})[0].id,"squat");
  assert.equal(aggregateDays([session("tennis")],[squat])[date].recoveryDebt,true);
  for (const e of [session("squat"),session("recovery"),{...session("ski"),src:"ski",meta:{key:"apres"}},
    {...session("lb"),src:"lb",meta:{gentle:true}}]) {
    assert.equal(aggregateDays([e],[squat])[date].recoveryDebt,false);
    assert.equal(planToday({date,sets:[squat],events:[e]})[0].id,"lb");
  }
  const old = rules.offsetDay(rules.localDay(),-60);
  const imported = {...squat,date:old,id:"fit:1"};
  const log = {k:"set",id:"log:fit:1",ref:"fit:1",date:old};
  assert.equal(aggregateDays([log],[imported])[old].recoveryDebt,false);
  assert.equal(aggregateDays([log,{id:"native",k:"habit",date:old}],[imported])[old].recoveryDebt,true);
  assert.equal(aggregateDays([],[{...imported,date:rules.localDay()}])[rules.localDay()].recoveryDebt,true);
});

test("High pain and red flags persist until the next check-in", () => {
  const old = {date:rules.offsetDay(date,-3),backPain:8,morningStiffness:9};
  assert.equal(planToday({date,latestAssessment:old})[0].id,"pause");
  assert.equal(planToday({date,latestAssessment:{...old,date:rules.offsetDay(date,-1)}})[0].id,"pause");
  assert.equal(planToday({date,latestAssessment:{...old,redFlags:["weakness"]}})[0].id,"safety");
});

test("O12 PRs need prior working history and award a single badge", () => {
  const bests = computeBests([]), set = lift("Bench");
  assert.deepEqual(updateBest(bests,{...set,warmup:true}),[]);
  assert.deepEqual(updateBest(bests,set),[]);
  assert.deepEqual(updateBest(bests,{...set,weightKg:90}),[]);
  assert.deepEqual(updateBest(bests,{...set,weightKg:110}),["5RM"]);
});

test("A10 a date-only red flag wins ambiguous ordering in either direction", () => {
  const clear = {date,ts:date+"T20:00:00Z",redFlags:[]};
  for (const [local,remote] of [[clear,alertEvent.meta],[alertEvent.meta,clear]]) {
    const app = client({initial:{events:[{...alertEvent,meta:local}],safetyReport:remote}});
    assert.match(app.liftView(),/Safety alert/);
  }
});

test("Brzycki limits, expanded recovery names, and rep-count PRs recompute after deletion", () => {
  assert.deepEqual([0,1,2,5,6,12,13,2.5].map(n => brzycki1RM(100,n)),[null,100,103,112.5,116,144,null,null]);
  assert.equal(brzycki1RM(61.25,1),61.25);
  for (const name of ["Flat Barbell Bench Press","Incline Barbell Bench Press"]) assert.equal(plan(name)[0].id,"bench");
  for (const name of ["Back Squat","Zercher Squat","Deadlift","Romanian Deadlift"]) assert.ok(rules.liftTags(name).includes("axial"));
  const sets = [[120,1],[95,5],[100,5],[100,3],[101,3],[101,3]].map(([weightKg,reps],i) =>
    ({...lift("Bench"),id:String(i),order:i,weightKg,reps,warmup:i===4})).reverse();
  const app = client({initial:{sets}});
  assert.equal(app.live.trophies.get("2"),"5RM");
  assert.equal(app.live.trophies.has("3"),false);
  assert.equal(app.live.trophies.has("4"),false);
  assert.equal(app.live.trophies.get("5"),"3RM");
  app.state.events.push({id:"x",k:"delete",ref:"2",date});
  app.refreshRecords();
  assert.equal(app.live.trophies.get("3"),"3RM");
});

test("Round 3 offset-equivalent, older, date-only and invalid instants cannot clear a flag", () => {
  const flag={date,ts:date+"T09:00:00Z",redFlags:true};
  for(const ts of [date+"T17:00:00+08:00",date+"T09:30:00+01:00",date,"invalid",undefined]){
    const clear={date,ts,redFlags:[]};
    assert.equal(store.latestCheckIn(flag,clear),flag);
    assert.equal(store.latestCheckIn(clear,flag),flag);
    const app=client({initial:{events:[flag,clear].map((meta,i)=>({...alertEvent,id:String(i),ref:String(i),meta}))}});
    assert.match(app.liftView(),/Safety alert/);
  }
  const newer={date,ts:date+"T04:01:00-05:00",redFlags:[]};
  assert.equal(store.latestCheckIn(flag,newer),newer);
});

test("Suspicious dates never extend streaks or create inherited properties",()=>{
  const days = aggregateDays(["0001-01-01","9999-12-31","__proto__","constructor"].map(d=>({...session(d),date:d})));
  assert.equal(Object.getPrototypeOf(days),null);
  assert.deepEqual(Object.keys(days),[]);
  assert.deepEqual(rules.computeRunStats({"0001-01-01":1,"9999-12-31":1,[date]:1}),{run:1,activeDays:1,misses:0});
});
