import test from "node:test";
import assert from "node:assert/strict";
import { client, date, memoryIDB, openTab, recoveryStorage } from "./_harness.mjs";
import { migrateV2 } from "../../web/src/core/model.js";
import { localDay, offsetDay, planToday, welcomeStats } from "../../web/src/core/rules.js";

const today = localDay();
const ack = {version:1,mode:"full",ts:1};
const environment = () => ({storage:recoveryStorage(),indexedDB:memoryIDB({...migrateV2(),safetyAck:ack})});

test("Onboarding replaces today's welcome, returning users see it once, safety takes priority",async()=>{
  const app = client({initial:{safetyAck:null}});
  app.showWelcome();
  assert.equal(app.ui.sheet,undefined);
  await app.settingsActions.setMode("tracking_only");
  assert.equal(app.state.lastWelcomeDate,today);
  app.showWelcome();
  assert.equal(app.ui.sheet,undefined);
  for (const initial of [{storageSafetyHold:true},{assessments:[{date:today,redFlags:["weakness"]}]}]) {
    const locked = client({initial});
    locked.showWelcome();
    assert.equal(locked.ui.sheet,undefined);
  }
  const env = environment(), {app:loaded} = await openTab(env);
  loaded.showWelcome();
  assert.match(loaded.ui.sheet.html,/Ready for a fresh week/);
  await loaded.saveWelcome(null);
  const {app:reopened} = await openTab(env);
  assert.equal(reopened.state.events.length,0);
  reopened.showWelcome();
  assert.equal(reopened.ui.sheet,undefined);
  reopened.state.lastWelcomeDate = offsetDay(today,-1);
  reopened.state.lang = "zh-Hant";
  reopened.showWelcome();
  assert.equal(reopened.ui.sheet.title,"歡迎回來");
  assert.match(reopened.ui.sheet.html,/今天身體有多僵硬？/);
});

test("Seven local dates, active weeks, calendar month and Progress run share live activity",()=>{
  const event = (day,k="session")=>({id:"e"+day,date:offsetDay(date,day),src:"lb",k});
  const stats = welcomeStats([event(-13),event(-6),event(-4,"assess"),event(-2,"habit"),event(-1),event(0),
    event(-3),{k:"delete",ref:"e-3"},event(1),event(-31)],[
    {id:"set",exercise:"Press",date:offsetDay(date,-2),reps:6}
  ],date);
  assert.deepEqual(stats.strip.map(d=>d.active),[true,false,true,false,true,true,true]);
  assert.deepEqual([stats.active,stats.weekly,stats.month,stats.run],[5,3,6,7]);
  const jan = welcomeStats([{k:"habit",date:"2025-12-31"}],[],"2026-01-01");
  assert.deepEqual([jan.active,jan.month,jan.run],[1,0,1]);
});

test("Daily Welcome extends yesterday's streak only after activity today",()=>{
  const events = Array.from({length:5},(_,i)=>({id:"e"+i,k:"session",src:"lb",date:offsetDay(date,-i-1)}));
  assert.equal(welcomeStats(events,[],date).run,5);
  events.push({id:"today",k:"session",src:"lb",date});
  assert.equal(welcomeStats(events,[],date).run,6);
});

test("All six stiffness choices commit with the welcome date and route immediately and after reload",async()=>{
  for (let score=0;score<=5;score++) {
    const env = environment(), {app} = await openTab(env);
    await app.saveWelcome(score);
    for (const view of [app,(await openTab(env)).app]) {
      const a = view.context().latestAssessment, card = planToday(view.context())[0];
      assert.deepEqual([view.state.lastWelcomeDate,a.date,a.scale,a.morningStiffness],[today,today,5,score]);
      assert.equal(card.id,score>=4 ? "pause" : "lb");
      assert.equal(!!card.caution,score===3);
    }
  }
});

test("Updating stiffness merges today's report and keeps soreness, notes and benchmarks",async()=>{
  const env = environment(), {app} = await openTab(env);
  const meta = {id:"a",date:today,ts:new Date(Date.now()-2000).toISOString(),scale:5,backPain:4,
    morningStiffness:3,notes:"Saved",hipFlexor:{leftCm:7}};
  await app.record([{id:"event",k:"assess",src:"lb",date:today,ref:meta.id,meta}]);
  await app.saveWelcome(0);
  const {app:reopened} = await openTab(env);
  for (const view of [app,reopened]) {
    const a = view.context().latestAssessment;
    assert.deepEqual([a.id,a.morningStiffness,a.backPain,a.notes,a.hipFlexor.leftCm],["a",0,4,"Saved",7]);
    assert.equal(view.live.today.events.length,1);
    assert.equal(view.state.assessments.length,1);
    assert.equal(planToday(view.context())[0].id,"pause");
  }
});

test("A partial check-in cannot invent a soreness measurement or undo a prior pain pause",async()=>{
  const env = environment(), {app} = await openTab(env);
  const meta = {id:"old",date:offsetDay(today,-1),backPain:8,trigger:"flexion",notes:"Yesterday"};
  await app.record([{id:"e",k:"assess",date:meta.date,meta}]);
  await app.saveWelcome(1);
  const {app:reopened} = await openTab(env);
  const a = reopened.context().latestAssessment;
  assert.deepEqual([a.backPain,a.notes,a.trigger],[undefined,undefined,"flexion"]);
  assert.equal(planToday(reopened.context())[0].id,"pause");
});

test("Failed or stale welcome writes cannot mark the day or clear another tab's safety report",async()=>{
  const failing = client({commit:async()=>{ throw Error("quota"); }});
  await assert.rejects(failing.saveWelcome(2),/quota/);
  assert.equal(failing.state.lastWelcomeDate,undefined);
  assert.equal(failing.state.events.length,0);
  const env = environment(), {app:a} = await openTab(env), {app:b} = await openTab(env);
  const meta = {id:"other",date:today,scale:5,backPain:5};
  await a.record([{id:"event",k:"assess",date:today,meta}]);
  await assert.rejects(b.saveWelcome(0),{name:"SafetyChanged"});
  assert.equal(b.state.lastWelcomeDate,undefined);
  assert.equal(planToday(b.context())[0].id,"pause");
});
