import test from "node:test";
import assert from "node:assert/strict";
import { client, memoryIDB, openTab, recoveryStorage } from "./_harness.mjs";
import { migrateV2 } from "../../web/src/core/model.js";
import { localDay, offsetDay, planToday } from "../../web/src/core/rules.js";

const date = localDay();
const environment = () => ({storage:recoveryStorage(),indexedDB:memoryIDB({
  ...migrateV2(),safetyAck:{version:1,mode:"full",ts:1}
})});
const assessment = (id,backPain,redFlags=[]) => ({
  id,k:"assess",src:"lb",date,ref:id,meta:{id,ts:Date.now()+1000,date,scale:5,backPain,redFlags}
});
const choose = (app,choice) => app.todayActions.checkInLimit(choice);
const standard = app => app.save({training:true,guided:"standard"});

test("ISS-05 a caution replay stays gentle on the finished day without advancing twice",async()=>{
  const {app,db} = await openTab(environment());
  await app.saveWelcome(3);
  await choose(app,"accept");
  for (const move of app.activeSession().moves) await app.todayActions.done();
  assert.equal(app.state.currentDay,2);
  app.todayActions.replayDay();
  const s = app.activeSession();
  assert.deepEqual([s.id,s.card.replayDay,s.card.caution,s.gentle,s.key],["lb-done",1,true,true,"g-1-r1"]);
  for (const move of s.moves) await app.todayActions.done();
  const saved = await db.read();
  assert.equal(saved.currentDay,2);
  assert.deepEqual(saved.events.filter(e=>e.k==="session").map(e=>e.meta.day),[1,1]);
});

test("ISS-05 reopening a caution completion offers review and replays Day 1 without advancing",async()=>{
  const env = environment(), {app,db} = await openTab(env);
  await app.saveWelcome(3);
  await choose(app,"accept");
  for (const move of app.activeSession().moves) await app.todayActions.done();
  const {app:other} = await openTab(env);
  assert.equal(other.activeSession().completedDay,1);
  assert.match(other.todayView(),/Day 1 complete.*Replay.*Review check-in/s);
  assert.doesNotMatch(other.todayView(),/Quick Routines|class="player"/);
  other.todayActions.replayDay();
  assert.equal(other.activeSession().key,"g-1-r1");
  for (const move of other.activeSession().moves) await other.todayActions.done();
  const saved = await db.read();
  assert.equal(saved.currentDay,2);
  assert.deepEqual(saved.events.filter(e=>e.k==="session").map(e=>e.meta.day),[1,1]);
});

for (const score of [3,4,5]) test(`${score}/5 accepts the limit, then Ignore restores Auto and durable full-session logging`,async()=>{
  const env = environment(), {app} = await openTab(env);
  if (score===4) await app.record([assessment("sore",4)]);
  else await app.saveWelcome(score);
  assert.match(app.todayView(),/limitPrompt.*>Accept<.*>Ignore</s);
  await choose(app,"accept");
  const {app:accepted} = await openTab(env);
  assert.doesNotMatch(accepted.todayView(),/limitPrompt|limitStatus/);
  assert.match(accepted.progressView(),/limitStatus.*>Ignore</s);
  assert.equal(accepted.canChooseSessions(),false);
  await assert.rejects(standard(accepted),{name:"SafetyAlert"});
  if (score===3) {
    assert.equal(accepted.sessionFor("ski",accepted.live.today).gentle,true);
    await accepted.todayActions.done();
    assert.equal(accepted.live.today.events.at(-1).meta.key,"g-1");
  } else {
    assert.doesNotMatch(accepted.todayView(),/class="player"|startAuto|Guided exercise paused/);
    assert.doesNotMatch(accepted.liftView(),/limitStatus|Guided exercise paused/);
    await assert.rejects(accepted.save({training:true,guided:"shorter"}),{name:"SafetyAlert"});
  }
  await choose(accepted,"ignore");
  assert.equal(accepted.canChooseSessions(),true);
  assert.doesNotMatch(accepted.todayView(),/limitPrompt|limitStatus|Check-in limit ignored today/);
  assert.match(accepted.todayView(),/startAuto/);
  assert.match(accepted.progressView(),/limitStatus.*Check-in limit ignored today.*>Accept</s);
  const {app:reopened,db} = await openTab(env);
  const s = reopened.sessionFor(null,reopened.live.today);
  assert.equal(s.key,"d-1");
  assert.deepEqual(s.cards,planToday({...reopened.context(),latestAssessment:null}));
  reopened.todayActions.choose("lb");
  reopened.document.hidden = false;
  await reopened.autoActions.startAuto();
  assert.equal(reopened.auto.key,s.key);
  reopened.autoActions.exitAuto();
  for (const move of s.moves) await reopened.todayActions.done();
  const rows = (await db.read()).events.filter(e=>e.meta?.key===s.key);
  assert.equal(rows.filter(e=>e.k==="move").length,s.moves.length);
  assert.equal(rows.filter(e=>e.k==="session").length,1);
  assert.equal((await db.read()).currentDay,2);
  assert.equal(reopened.live.today.events.filter(e=>e.k==="assess").length,1);
});

test("A new report, even with the same score, invalidates stale choices and guided writes",async()=>{
  const env = environment(), {app} = await openTab(env);
  await app.saveWelcome(5);
  await choose(app,"ignore");
  const {app:stale} = await openTab(env);
  await app.record([assessment("new",5)]);
  await choose(stale,"ignore");
  assert.equal(stale.ui.toasts.at(-1),"Check-in choice could not be saved");
  await assert.rejects(standard(stale),{name:"SafetyAlert"});
  const {app:reopened} = await openTab(env);
  assert.match(reopened.todayView(),/limitPrompt/);
  assert.equal(reopened.state.limitDecision,null);
  await choose(reopened,"ignore");
  await standard(reopened);
  await choose(reopened,"accept");
  await assert.rejects(standard(reopened),{name:"SafetyAlert"});
});

test("Local midnight expires the choice in the plan and the database guard",async()=>{
  const env = environment(), {app} = await openTab(env);
  await app.saveWelcome(4);
  await choose(app,"ignore");
  assert.equal(planToday({...app.context(),date:offsetDay(date,1)})[0].id,"pause");
  const saved = env.indexedDB.stores.get("kv").get("state").value;
  saved.limitDecision.date = offsetDay(date,-1);
  await assert.rejects(standard(app),{name:"SafetyAlert"});
  assert.match(app.todayView(),/limitPrompt/);
});

test("An ignored score never overrides neurological flags, storage holds or tracking only",async()=>{
  for (const flag of ["radiating_leg_pain","numbness_tingling","weakness"]) {
    const env = environment(), {app} = await openTab(env);
    await app.saveWelcome(5);
    await choose(app,"ignore");
    const {app:other} = await openTab(env);
    await other.record([assessment("flagged",5,[flag])]);
    await assert.rejects(standard(app),{name:"SafetyAlert"});
    assert.match(app.todayView(),/Seek emergency medical care/);
    assert.doesNotMatch(app.todayView(),/checkInLimit|startAuto/);
    await assert.rejects(app.record([{id:"m",k:"move",date}]),{name:"SafetyAlert"});
  }
  const env = environment(), {app} = await openTab(env);
  await app.saveWelcome(4);
  await choose(app,"ignore");
  for (const prefs of [{safetyAck:{mode:"tracking_only",version:1,ts:2}},{storageSafetyHold:true,safetyAck:app.state.safetyAck}]) {
    await app.save({prefs});
    await assert.rejects(standard(app),{name:"SafetyAlert"});
    assert.doesNotMatch(app.todayView(),/checkInLimit|startAuto/);
  }
});

test("A failed choice stays pending and its controls are localized",async()=>{
  const app = client({initial:{lang:"zh-Hant",events:[assessment("a",5)]},commit:async()=>{throw Error("quota");}});
  await choose(app,"ignore");
  assert.match(app.todayView(),/引導訓練已暫停.*>接受<.*>忽略</s);
  assert.equal(app.ui.toasts.at(-1),"無法儲存檢視限制的選擇");
  assert.equal(app.canChooseSessions(),false);
});

test("Offline choices and moves survive local storage reload and IndexedDB recovery",async()=>{
  const env = environment(), offline = {storage:env.storage};
  const {app} = await openTab(offline);
  await app.record([assessment("offline",4)]);
  await choose(app,"ignore");
  const {app:reopened} = await openTab(offline);
  await reopened.todayActions.done();
  const {app:recovered} = await openTab(env);
  assert.doesNotMatch(recovered.todayView(),/limitPrompt|limitStatus|Check-in limit ignored today/);
  assert.match(recovered.progressView(),/Check-in limit ignored today/);
  assert.equal(recovered.live.events.filter(e=>e.k==="move").length,1);
  await standard(recovered);
});
