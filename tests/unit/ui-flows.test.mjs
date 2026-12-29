import test from "node:test";
import assert from "node:assert/strict";
import { data } from "./_fixtures.mjs";
import { alertEvent, client, date, lift, memoryIDB, openTab, recoveryStorage, session, tabs } from "./_harness.mjs";
import { planToday, aggregateDays } from "../../web/src/core/rules.js";
import * as rules from "../../web/src/core/rules.js";
import * as store from "../../web/src/core/store.js";

test("Sport Packs start off, including the completed Today screen and stale selections",()=>{
  assert.deepEqual(store.migrateV2().sportPacks,{ski:false,racket:false});
  const ctx={date,events:[],sets:[lift("Tennis")],skiDate:date};
  assert.ok(!planToday(ctx).some(c=>["ski","tennis"].includes(c.id)));
  const app=client({initial:{skiDate:date}});
  for (const id of ["ski","tennis"]) assert.equal(app.sessionFor(id,ctx).id,"lb");
  app.sheetActions.sessions();
  assert.doesNotMatch(app.ui.sheet.html+app.todayView(),/Ski Prep|Racket Sports|skiDate|skiPhase/);
  const completed=client({initial:{events:[{id:"d",k:"session",src:"lb",date:rules.localDay(),meta:{day:1}}]}});
  assert.match(completed.todayView(),/Day 1 complete/);
  assert.doesNotMatch(completed.todayView(),/Ski Prep|data-value="ski"/);
  for (const exercise of ["Tennis","Badminton","Pickleball"]) {
    const on={date,sportPacks:{ski:false,racket:true},sets:[lift(exercise)]};
    assert.equal(planToday(on)[0].id,"tennis");
    assert.equal(planToday({...on,events:[session("tennis")]})[0].id,"lb");
  }
});
test("Sport Pack controls reveal trip fields only while enabled and keep an explicit opt-out",async()=>{
  const app=client();
  const settings=()=>{app.settingsSheet();return app.ui.sheet.html;};
  const change=(id,checked,value)=>app.changeSetting({target:{id,checked,value}});
  app.safetySheet();
  assert.doesNotMatch(app.ui.sheet.html,/sport packs|weight unit|ski trip/i);
  assert.match(settings(),/Sport Packs.*Ski Prep pack.*Racket sports recovery/s);
  assert.doesNotMatch(settings(),/skiDate|skiPhase/);
  change("skiPack",true);
  assert.match(app.document.innerHTML,/id="skiDate".*id="skiPhase"/s);
  change("skiDate",false,date);
  change("racketPack",true);
  assert.match(settings(),/id="skiDate" type="date" value="2026-12-23"/);
  app.sheetActions.sessions();
  assert.match(app.ui.sheet.html,/Ski Prep.*Racket Sports Recovery/s);
  assert.doesNotMatch(app.ui.sheet.html,/skiDate|skiPhase/);
  change("skiPack",false);
  assert.equal(app.document.innerHTML,"");
  assert.doesNotMatch(settings(),/skiDate|skiPhase/);
  const saved=app.validateBackup(JSON.parse(app.backupJSON()));
  assert.equal(saved.skiDate,date);
  assert.deepEqual(saved.sportPacks,{ski:false,racket:true});
  await app.restore(saved);
  assert.doesNotMatch(app.todayView(),/Ski Prep/);
});

test("Quick sessions can finish without advancing Daily Mobility or clearing unrelated recovery",async()=>{
  for(const {id} of data.quickRoutines) {
    const app=client({initial:{currentDay:9}});
    const session=app.sessionFor(id,app.live.today);
    for(let i=0;i<session.moves.length;i++) await app.todayActions.done();
    assert.equal(app.live.today.events.at(-1).ref,id);
    assert.equal(app.live.today.events.at(-1).k,"session");
    assert.equal(app.state.currentDay,9);
    assert.deepEqual(app.state.completedDays,{});
    const debt=aggregateDays(app.live.today.events,[{...lift("Squat"),date:rules.localDay()}])[rules.localDay()].recoveryDebt;
    assert.equal(debt,id!=="squat");
  }
});
test("Check-in keeps everyday ratings, notes and red flags visible above optional benchmarks",async()=>{
  const app=client(),html=app.checkIn();
  const [main,optional]=html.split("<details><summary>Optional mobility benchmarks</summary>");
  assert.match(main,/Soreness \/ Discomfort \(0–10\).*Stiffness \(0–10\).*name="notes".*Red flags.*name="flag"/s);
  assert.doesNotMatch(main,/name="trigger"|name="liftLeft"/);
  for (const field of ["backPain","morningStiffness"]) assert.equal(main.split('name="'+field+'"').length,12);
  for (const label of ["Directional Trigger","Upright Hip-Flexor Benchmark","Modified Thomas Test","Active Hamstring Sweep (ASLR)","Core Anti-Rotation Hold"])
    assert.ok(optional.split("</details>")[0].includes(label));
  const form=new FormData();
  for(const [k,v] of Object.entries({backPain:"5",morningStiffness:"3",notes:"Desk day",trigger:"none"})) form.set(k,v);
  await app.document.submit({preventDefault(){},target:{id:"checkIn",data:form}});
  const a=app.context().latestAssessment;
  assert.deepEqual([a.backPain,a.morningStiffness,a.notes,a.redFlags],[5,3,"Desk day",[]]);
  assert.equal(app.canChooseSessions(),false);
  assert.doesNotMatch(app.todayView(),/Quick Routines|Post-Leg Day/);
  for (const [field,limit] of [["backPain",7],["morningStiffness",8]]) {
    for(const [value,id] of [[4,"squat"],[5,"lb"],[limit-1,"lb"],[limit,"pause"]])
      assert.equal(planToday({date,assessment:{[field]:value},sets:[lift("Squat")]})[0].id,id);
  }
});
test("Back comfort preference keeps the original values and readable option labels",()=>{
  const app=client();
  for(const [value,label] of Object.entries({standard:"Standard",flexion:"Avoid deep rounding (flexion)",extension:"Avoid deep arching (extension)"})) {
    app.changeSetting({target:{id:"sensitivity",value}});
    app.settingsSheet();
    assert.match(app.ui.sheet.html,/Back comfort preference/);
    assert.ok(app.ui.sheet.html.includes('<option value="'+value+'" selected>'+label+'</option>'));
    assert.equal(app.validateBackup(JSON.parse(app.backupJSON())).sensitivity,value);
  }
});

test("A2 safety transition forces focused Lift to redraw and blocks stale controls", async () => {
  const {a,b:app}=await tabs();
  await a.record([alertEvent]);
  await app.refreshDurable();
  assert.equal(app.ui.renders,1);
  assert.match(app.liftView(),/Safety alert/);
  for (const key of ["addLift","template","commitSet","deleteSet"]) assert.throws(() => app.liftActions[key]("Bench"),/Safety alert active/);
  assert.equal(app.state.workout.length,0);
  assert.deepEqual([...app.checkIn().matchAll(/name="flag" value="([^"]+)" checked/g)].map(m=>m[1]),["weakness"]);
});

test("N5 hostile custom exercises never become markup", () => {
  const valid = {exercise:"Curl",tags:[],timed:false,rest:90};
  const app = client();
  const backup = {schema:"goodstretch.backup.v3",state:app.state};
  assert.deepEqual(app.validateBackup(backup),app.state);
  for (const bad of [{rest:3601},{rest:1.5},{timed:1},{tags:[3]},{exercise:" "},{rest:"<img onerror=alert(1)>"}]) {
    app.state.custom = [{...valid,...bad}];
    assert.throws(() => app.validateBackup(backup),/Invalid GoodStretch backup/);
  }
  assert.doesNotMatch(app.liftPicker(),/<img/);
  app.state.custom = [valid];
  app.state.safetyAck = "invalid";
  assert.throws(() => app.validateBackup(backup),/Invalid GoodStretch backup/);
});

test("O8 completed day remains visible on Today for that calendar date", () => {
  const event = {id:"lb",k:"session",src:"lb",date:rules.localDay(),meta:{day:4}};
  const app = client({initial:{events:[event],currentDay:5}});
  assert.match(app.todayView(),/Day 4 complete ✓/);
  assert.match(app.todayView(),/data-action="sessions"/);
  assert.doesNotMatch(app.todayView(),/Day 5/);
});

test("O4/O5 compact Progress budget and local check-in summary", () => {
  const app = client();
  const visible = app.progressView().replace(/<details>[\s\S]*?<\/details>/g,"").replace(/<[^>]*>/g," ").replace(/\s+/g," ").trim();
  assert.ok(visible.length <= 550,`Progress has ${visible.length} characters`);
  for (const h of data.habits) assert.ok(!visible.includes(h.desc));
  assert.match(app.liftView(),/id="dayLog"/);
  assert.match(app.liftView(),/data-action="picker"/);
});

test("A11 session player resolves each planned card to its exact program sequence", () => {
  const app = client({initial:{sportPacks:{ski:true,racket:true}}});
  const ids = (id,sets = []) => app.sessionFor(id,{date,events:[],sets}).moves.map(m => m.id);
  for (const [phase,expected] of Object.entries({
    phase1:["S06","S02","S01","S03","S04","E01"],
    phase2:["S06","S02","S01","S05","S03","S04"],
    apres:["E01","E02","E06","S06","E10","E03"]
  })) {
    app.state.skiPhase = phase;
    assert.deepEqual(ids("ski"),expected);
  }
  assert.deepEqual(ids("posture"),["U04","U03","U01","U02"]);
  assert.deepEqual(ids("squat",[lift("Back Squat")]),["S06","S02","E06","E10","E03","E01"]);
  assert.deepEqual(ids("bench",[lift("Bench")]),["U01","U03","U02"]);
  assert.deepEqual(ids("tennis",[lift("Tennis")]),["U03","E06","E12","E01"]);
  assert.deepEqual(ids("lb"),["E02","E04","E05","E06","E07","E10"]);
});

test("completed stretch and ski sessions remain accessible and repeatable without double-advancing program day",async()=>{
  const today = rules.localDay();
  const app = client({initial:{sportPacks:{ski:true,racket:false},currentDay:5,events:[
    {id:"lb1",k:"session",src:"lb",date:today,meta:{key:"d-4",day:4}},
    {id:"sk1",k:"session",src:"ski",date:today,meta:{key:"phase1"}}
  ]}});
  assert.match(app.todayView(),/Review \/ Replay/);
  assert.match(app.todayView(),/data-value="ski"/);
  app.todayActions.choose("lb-done");
  assert.match(app.todayView(),/Repeat round/);
  app.todayActions.repeat();
  assert.match(app.todayView(),/Done ✓/);
  app.todayActions.choose("ski");
  assert.match(app.todayView(),/Repeat round/);
  app.todayActions.repeat();
  assert.match(app.todayView(),/Done ✓/);
  assert.equal(app.state.currentDay,5);
});

test("4.1 lower-back phase rail keeps all 30 actions, current day and gentle/standard marks",()=>{
  const app=client({initial:{currentDay:9,legacyCompleted:{1:"standard",8:"gentle"}}});
  const html=app.phaseRail();
  assert.deepEqual(html.split('class="phaseWeek"').slice(1).map(w=>w.match(/data-action="programDay"/g).length),[7,7,7,9]);
  for(const [cls,n] of [["std",1],["gentle",8],["curr",9]])
    assert.match(html,new RegExp('phaseNode +'+cls+'" data-action="programDay" data-value="'+n+'"'));
});

test("Today distinguishes lower, open, and hold prescriptions",()=>{
  const {compactRx}=client();
  for(const [id,hold,action] of [["E11",3,"lower"],["S01",4,"lower"],["U03",3,"open"],["E04",5,"hold"]]) {
    assert.equal(compactRx({id,hold,rx:"2 sets × 8 reps/side"}),`2×8/side · ${hold}s ${action}`);
  }
  assert.equal(compactRx({id:"S01",hold:4,rx:"3 sets × 6–8 reps/side"}),"3×6–8/side · 4s lower");
  assert.equal(compactRx({id:"E01",hold:10,rx:"2 sets × 30s"}),"2×30s");
});

test("First-use gate requires a checked box, and records only a durable choice",async()=>{
  const app=client({initial:{safetyAck:null}});
  app.safetySheet();
  assert.equal(app.ui.sheet.title,"Before you begin");
  assert.match(app.ui.sheet.html,/id="understandSafety" type="checkbox">/);
  assert.match(app.ui.sheet.html,/data-value="full" disabled/);
  assert.equal(app.canChooseSessions(),false);
  await app.settingsActions.setMode("full");
  assert.equal(app.state.safetyAck,null);
  app.document.checked=true;
  await app.settingsActions.setMode("full");
  assert.equal(app.state.safetyAck.mode,"full");
  const saved=app.validateBackup(JSON.parse(app.backupJSON()));
  assert.ok(saved.safetyAck.ts>0);
  for (const change of [{version:2},{mode:"other"},{ts:-1},{ts:null}])
    assert.throws(()=>app.validateBackup({schema:"goodstretch.backup.v3",state:{...saved,safetyAck:{...saved.safetyAck,...change}}}));
  const failing=client({initial:{safetyAck:null},commit:async()=>{throw Error("quota");}});
  await assert.rejects(failing.settingsActions.setMode("tracking_only"),/quota/);
  assert.equal(failing.state.safetyAck,null);
});
test("Tracking only suppresses exercise routes, persists on reopen and survives backup restore",async()=>{
  const env={storage:recoveryStorage(),indexedDB:memoryIDB(store.migrateV2())};
  const {app}=await openTab(env);
  await app.settingsActions.setMode("tracking_only");
  await app.logSets([{...lift("Back Squat"),date:rules.localDay()}]);
  const {app:reopened}=await openTab(env);
  assert.equal(reopened.state.safetyAck.mode,"tracking_only");
  assert.equal(reopened.live.sets.length,1);
  assert.equal(reopened.canChooseSessions(),false);
  for (const view of [reopened.todayView(),reopened.movesView()]) {
    assert.match(view,/Tracking only/);
    assert.doesNotMatch(view,/class="player"|data-action="choose"/);
  }
  assert.match(reopened.liftView(),/id="dayLog"/);
  assert.doesNotMatch(reopened.liftView()+reopened.progressView(),/Post-Squat|data-action="choose"|data-action="programDay"/);
  await reopened.restore({...reopened.state,safetyAck:{mode:"full",version:1,ts:2}});
  assert.equal(reopened.state.safetyAck.mode,"tracking_only");
});
test("Pain and stiffness override heavy lift cards, stale selections and emergency guidance",()=>{
  for(const [assessment,id] of [[{backPain:7},"pause"],[{morningStiffness:8},"pause"],[{redFlags:true},"safety"],
    [{backPain:5},"lb"],[{morningStiffness:5},"lb"],[{morningStiffness:7},"lb"],[{backPain:6},"lb"]]){
    const ctx={date,latestAssessment:{date,...assessment},sets:[lift("Back Squat"),lift("Bench"),lift("Tennis")]};
    const cards=planToday(ctx);
    assert.deepEqual(cards.map(c=>c.id),[id]);
    const app=client({initial:{safetyReport:ctx.latestAssessment}});
    const chosen=app.sessionFor("ski",{date,sets:ctx.sets,events:[]});
    if(id==="lb") assert.equal(chosen.gentle,true);
    else {
      assert.equal(chosen.safety,true);
      for(const html of [app.todayView(),app.movesView(),app.liftView(),app.progressView()])
        assert.match(html,id==="pause"?/Guided exercise paused/:/Seek emergency medical care/);
    }
  }
  assert.equal(planToday({date,assessment:{backPain:4,morningStiffness:4},sets:[lift("Back Squat")]})[0].id,"squat");
});
