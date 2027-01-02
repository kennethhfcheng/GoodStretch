import test from "node:test";
import assert from "node:assert/strict";
import { data, read } from "./_fixtures.mjs";
import { client, tabs } from "./_harness.mjs";
import { prescription, prescribedSeconds } from "../../web/src/core/prescription.js";
import { elapsedSeconds, fitTime } from "../../web/src/core/time.js";
import { normalizeAssessment, pauseGuidance, shorterRoutine } from "../../web/src/core/rules.js";

test("Auto parses every scheduled exercise and completes each set, side and rest exactly once",()=>{
  const {nextPhase} = client();
  const moves = [...data.weeks,...data.skiProgram.phases,data.postureProgram,data.gentleDay].flatMap(g=>g.moves);
  assert.equal(moves.length,52);
  assert.equal(new Set(moves.map(m=>m.id)).size,22);
  for (const move of moves) {
    const p = prescription(move);
    assert.equal(p.sets,Number(move.rx[0]));
    assert.equal(p.bilateral,move.rx.includes("/side"));
    if (p.holdSec) assert.equal(p.holdSec,move.hold);
    else assert.ok(p.reps>0 && p.activeSec>=4*p.reps);
    let step = {phase:"ready"}, duration=0;
    const phases=[];
    for (let n=0;n<30 && step.phase!=="log";n++) {
      step=nextPhase(step,p);
      phases.push(step);
      duration+=step.seconds || 0;
    }
    assert.equal(phases.at(-1).phase,"log");
    assert.equal(phases.filter(x=>x.phase==="rest").length,p.sets-1);
    assert.equal(phases.filter(x=>x.phase==="active").length,p.sets*(p.bilateral?2:1));
    const switches = p.bilateral ? p.sets : 0;
    assert.equal(phases.filter(x=>x.phase==="switch" && x.seconds===7).length,switches);
    assert.equal(duration,prescribedSeconds(move));
  }
});

test("Auto honors scheduled durations, combined tempos, rep ranges and default rest",()=>{
  const parse=(rx,hold=0,rest=0)=>prescription({rx,hold,rest});
  assert.equal(parse("2 sets × 10 reps/side (3s top pause)").summaryText,"2 sets of 10 reps per side");
  assert.equal(parse("2 sets × 10 reps/side (3s top pause)").activeSec,50);
  assert.equal(parse("2 sets × 20s").summaryText,"2 sets of 20 seconds");
  assert.equal(parse("2 sets × 20s").restSec,20);
  assert.equal(parse("1 × 60–90s slow 4s/6s nasal breathing",75).activeSec,75);
  assert.equal(parse("3 sets × 6–8 reps/side (4s slow eccentric lower)",4).activeSec,30);
  assert.equal(parse("2 sets × 8 reps/side (2s hold · 3s lower)",2).activeSec,48);
  assert.equal(parse("1 × 8 reps").activeSec,32);
});

test("An overlapping tab cannot log a guided move twice",async()=>{
  const {a,b,db}=await tabs();
  await a.todayActions.done();
  await assert.rejects(b.todayActions.done(),{name:"AbortError"});
  assert.equal((await db.read()).events.filter(e=>e.k==="move").length,1);
});

test("New and legacy scales share a normalized, bounded safety decision",()=>{
  for (const field of ["backPain","morningStiffness"]) {
    for (let n=0;n<=5;n++) {
      assert.equal(pauseGuidance({scale:5,[field]:n}),n>=4);
      assert.equal(shorterRoutine({scale:5,[field]:n}),n>=3);
    }
    for (let n=0;n<=10;n++) {
      const normalized=normalizeAssessment({[field]:n});
      assert.equal(normalized[field],Math.round(n/2));
      assert.deepEqual(normalizeAssessment(normalized),normalized);
    }
  }
  const app=client({initial:{assessments:[{id:"old",pain:8,stiffness:5}]}});
  app.refreshRecords();
  assert.equal(app.context().latestAssessment.backPain,4);
  assert.equal(app.context().latestAssessment.morningStiffness,3);
});

test("Lift time parsing and formatting preserve hours, minutes and seconds",()=>{
  assert.equal(elapsedSeconds("2:04"),124);
  assert.equal(elapsedSeconds("1:02:03"),3723);
  assert.ok(Number.isNaN(elapsedSeconds("1:60")));
  assert.equal(fitTime(3723),"01:02:03");
  assert.equal(fitTime(0),"");
});

test("Credits, all notice paragraphs and every static UI phrase are localized",()=>{
  const {strings}=JSON.parse(read("web/data/locales/zh-Hant.json"));
  const pages=read("THIRD_PARTY_NOTICES.md").replaceAll("\r\n","\n").split("\n## ").slice(1);
  for (const page of pages) for (const line of page.split("\n").filter(x=>x && !x.startsWith("https://"))) assert.ok(strings[line],line);
  for (const name of ["ui/auto-session","core/prescription","views/settings","views/progress","views/today","ui/stage","ui/sheets","views/stretch","views/lift/track","ui/swipe-builder","core/swipe"]) {
    for (const [,key] of read("web/src/"+name+".js").matchAll(/\bt\("([^"]+)"/g)) assert.ok(strings[key],key);
  }
  for (const key of ["How to","Make it easier","1 set of {amount}","{n} sets of {amount}"]) assert.ok(strings[key],key);
});

test("Auto starts in ready, pauses when hidden and skips setup without credit or an early log", async () => {
  const app=client({initial:{voiceGuidance:false,zenMusic:false}});
  app.navigation.page="Today";
  app.document.hidden=false;
  await app.autoActions.startAuto();
  const a=app.auto;
  assert.equal(a.phase,"ready");
  assert.equal(a.seconds,15);
  assert.deepEqual(a.opening,["setup_E02"]);
  await app.autoActions.startAuto();
  assert.equal(app.auto,a);
  app.document.hidden=true;
  app.syncAuto();
  assert.equal(a.paused,true);
  app.document.hidden=false;
  app.autoActions.skipAuto();
  assert.equal(a.phase,"active");
  assert.equal(a.cursor,0);
  assert.deepEqual(a.pendingCue,["form_E02"]);
  app.autoActions.pauseAuto();
  assert.equal(a.pendingCue,null);
  app.autoActions.exitAuto();
  assert.equal(app.auto,null);
  assert.ok(!app.context().events.some(e=>e.k==="move" || e.k==="session"));
  await app.autoActions.startAuto();
  assert.equal(app.auto.phase,"ready");
  app.autoActions.skipAuto();
  app.autoActions.skipAuto();
  assert.equal(app.auto.cursor,1);
  app.autoActions.prevAuto();
  assert.equal(app.auto.phase,"ready");
  assert.deepEqual(app.auto.opening,["setup_E02"]);
  app.autoActions.exitAuto();
});
