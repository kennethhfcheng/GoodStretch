import test from "node:test";
import assert from "node:assert/strict";
import {client,date,lift,tabs} from "./_harness.mjs";
import {MAX_BACKUP_BYTES,parseBackup,serializeBackup} from "../../web/src/core/backup.js";
import {exportLiftCsv,parseImportCsv} from "../../web/src/core/csv.js";
import {aggregateDays,localDay} from "../../web/src/core/rules.js";
import {solvePlates} from "../../web/src/core/lift-tools.js";
import {matchesExercise} from "../../web/src/core/search.js";

const routine={id:"r1",name:"Example",moves:[{id:"E04",hold:30,sets:1,rest:0}]};
const ack={version:1,mode:"full",ts:1};
const raw="Date,Exercise,Weight (kgs),Reps\n2026-01-01,New curl,40,10\n";

function fields(app,nodes) {
  const find=app.document.querySelector.bind(app.document);
  app.document.querySelector=key=>Object.hasOwn(nodes,key) ? nodes[key] : find(key);
}
async function preview(app,csv=raw) {
  const summary={};
  fields(app,{"#csvText":{value:csv},"#csvUnit":{value:"kg"},"#csvPreview":summary});
  await app.settingsActions.previewCsv();
  assert.match(summary.innerHTML,/Confirm import/);
  return ()=>app.settingsActions.previewCsv("yes",{});
}
const plate=(app,kg,value)=>app.changeSetting({target:{dataset:{plate:String(kg)},value,checkValidity:()=>true}});

test("Removing a selected custom routine cancels guidance without crediting the last daily move",async()=>{
  const {a,b,db}=await tabs();
  Object.assign(a.state,{safetyAck:ack,stretchRoutines:[routine],voiceGuidance:false,zenMusic:false});
  await a.savePrefs("safetyAck","stretchRoutines","voiceGuidance","zenMusic");
  a.todayActions.choose("lb");
  const total=a.activeSession().moves.length;
  for(let i=1;i<total;i++) await a.todayActions.done();
  assert.equal(a.activeSession().checked.filter(x=>!x).length,1);
  const day=a.state.currentDay;
  a.todayActions.choose("custom:r1");
  const displayed=a.activeSession();
  a.document.hidden=false;
  await a.autoActions.startAuto();
  assert.ok(a.auto);
  a.state.timer={gen:1,meta:{key:displayed.key}};
  b.state.stretchRoutines=[];
  await b.savePrefs("stretchRoutines");
  await a.refreshDurable();
  assert.equal(a.auto,null);
  assert.equal(a.state.timer,null);
  assert.equal(a.practice.selection,null);
  assert.match(a.todayView(),/no longer available/);
  await a.todayActions.done();
  a.todayActions.choose("lb");
  await a.todayActions.done(displayed.key);
  await a.finishMove(displayed);
  const snapshot=await db.read();
  assert.equal(snapshot.events.length,total-1);
  assert.equal(snapshot.currentDay,day);
});

test("An unrefreshed tab cannot finish a deleted routine even if deletion races Done",async()=>{
  const {a,b,db}=await tabs();
  a.state.stretchRoutines=[routine];
  await a.savePrefs("stretchRoutines");
  a.todayActions.choose("custom:r1");
  await b.savePrefs("stretchRoutines");
  await assert.rejects(a.todayActions.done(),{name:"AbortError"});
  assert.equal((await db.read()).events.length,0);
});

test("CSV occurrence counts distinguish timed, distance-only, calories, RPE and tags",()=>{
  const run={date,exercise:"Run",seconds:600,distanceUnit:"km",distance:5,calories:150};
  const row={date,exercise:"Row",distanceUnit:"m",distance:500};
  const squat=lift("Squat");
  const existing=[run,row,squat];
  const incoming=[...existing,{...run,distance:6},{...run,distanceUnit:"mi"},{...run,calories:135},
    {...row,distance:2000},{...squat,rpe:8.5},{...squat,tag:"failure"},{...squat,tag:"dropset"}];
  const csv=exportLiftCsv(incoming);
  const result=parseImportCsv(csv,{existing});
  assert.equal(result.duplicates,3);
  assert.equal(result.sets.length,7);
  assert.equal(parseImportCsv(csv,{existing:[...existing,...result.sets]}).duplicates,10);
});

test("One confirm in flight and two stale tabs import precisely one durable occurrence",async()=>{
  const {a,b,db}=await tabs();
  const submitA=await preview(a), submitB=await preview(b);
  await Promise.all([submitA(),submitA()]);
  await submitB();
  const saved=await db.read();
  assert.equal(saved.sets.length,1);
  assert.equal(saved.events.length,1);
  assert.equal(saved.custom.length,1);
  assert.equal(b.live.sets.length,1);
});

test("12,000 sets round-trip through CSV, durable storage and JSON, oversized projections never commit",async()=>{
  const {a,db}=await tabs();
  const csv="Date,Exercise,Weight (kgs),Reps\n"+"2026-01-01,New curl,40,10\n".repeat(12000);
  const confirm=await preview(a,csv);
  await confirm();
  const saved=await db.read(), json=serializeBackup(saved);
  assert.ok(Buffer.byteLength(json)>5*1024*1024 && Buffer.byteLength(json)<MAX_BACKUP_BYTES);
  const restored=parseBackup(json).state;
  assert.equal(restored.sets.length,12000);
  assert.equal(restored.events.length,12000);
  // JSON omits absent optional fields. Compare each serialized row individually.
  saved.sets.forEach((row,i)=>assert.equal(JSON.stringify(restored.sets[i]),JSON.stringify(row)));
  let writes=0;
  const nearLimit=client({initial:{sets:[{...lift("Press"),notes:"測".repeat(Math.floor(MAX_BACKUP_BYTES/3)-500)}]},commit:()=>writes++});
  const overflow=await preview(nearLimit,csv);
  await assert.rejects(overflow(),/too large/);
  assert.equal(writes,0);
  assert.equal(nearLimit.state.sets.length,1);
  assert.equal(nearLimit.state.custom.length,0);
});

test("Comment edits preserve all measurements on Plank, weighted carries and combined timed exercises",async()=>{
  const app=client();
  const rows=[
    {exercise:"Plank",weightKg:0,reps:0,seconds:60},
    {exercise:"Farmer Carry",weightKg:20,reps:1,seconds:60,distance:50,distanceUnit:"m",calories:12},
    {exercise:"Running",weightKg:15,reps:2,seconds:90,distance:1,distanceUnit:"km",calories:20},
    {exercise:"Wall Hold",category:"Legs",seconds:45}
  ].map(s=>({...s,date:app.day}));
  await (await preview(app,exportLiftCsv(rows)))();
  assert.equal(app.state.custom.find(ex=>ex.exercise==="Wall Hold").timed,true);
  for (const before of [...app.live.sets]) {
    app.liftActions.openExercise(before.exercise);
    app.liftActions.editSet(before.id);
    const html=app.liftView();
    if (before.exercise==="Farmer Carry") assert.match(html,/data-lift="weight"/);
    else {
      assert.match(html,/data-lift="time"/);
      assert.doesNotMatch(html,/class="row wrap effort"/);
    }
    app.readLiftField({dataset:{lift:"notes"},value:"Still here"});
    await app.liftActions.commitSet();
    const after=app.live.sets.find(s=>s.exercise===before.exercise);
    for (const k of ["weightKg","reps","seconds","distance","distanceUnit","calories"]) assert.equal(after[k],before[k],before.exercise+" "+k);
    assert.equal(after.notes,"Still here");
  }
});

test("Invalid tags, malformed measurements and duplicate record IDs cannot replace durable history",async()=>{
  const {a,db}=await tabs();
  await a.logSets([lift("Original")]);
  const prior=await db.read();
  const set=lift("Other"), event={id:"x",k:"habit",date};
  const invalid=[{sets:[set,set]},{events:[event,event]},...[{tags:"squat"},{tags:[42]},{tags:null},{weightKg:-1},{distance:"3"},
    {reps:1.5},{seconds:-1},{calories:false},{tag:"constructor"},{rpe:7.2}].map(extra=>({sets:[{...set,...extra}]}))];
  for (const bad of invalid) {
    a.document.value=serializeBackup(bad);
    assert.throws(()=>parseBackup(a.document.value));
    await assert.rejects(a.settingsActions.applyRestore());
  }
  assert.deepEqual(await db.read(),prior);
});

test("Nearest plate load uses actual available pairs, including gaps, and warmup solver remains a floor",()=>{
  for (const [target,available,want] of [[60.75,{20:2,.5:2},61],[28,{10:2,5:1},30],[38,{10:1},40],[57,{20:1,.5:1},60]]) {
    const app=client({initial:{plateInventory:available}});
    app.liftActions.openExercise("Deadlift");
    app.readLiftField({dataset:{lift:"weight"},value:String(target)});
    app.liftActions.plates();
    assert.ok(app.ui.sheet.html.includes("Closest loadable · "+want+" kg"));
    assert.ok(solvePlates(target,{available}).achievableKg<=target);
  }
});

test("Rep-based stretch defaults are 30 seconds, repeated save is guarded, and custom sessions count toward Mobility",async()=>{
  const app=client();
  const rows={lastElementChild:{scrollIntoView(){}}};
  fields(app,{"#stretchRows":rows,"input:invalid":null,"#stretchName":{value:"Set"}});
  app.stretchActions.editStretch();
  app.stretchActions.addStretch("E04");
  await Promise.all([app.stretchActions.saveStretch(),app.stretchActions.saveStretch()]);
  assert.equal(app.state.stretchRoutines.length,1);
  assert.equal(app.state.stretchRoutines[0].moves[0].hold,30);
  const today=localDay();
  const summary=aggregateDays([{date:today,k:"session",id:"s",src:"custom"}],[],"Back")[today];
  assert.ok(summary.mobility);
  assert.equal(summary.sessions,1);
});

test("Stale preference edits merge per item and failed writes never leak into state",async()=>{
  const {a,b,db}=await tabs();
  for(const [app,name,kg] of [[a,"Deadlift",10],[b,"Back Squat",20]]) {
    app.liftActions.openExercise(name);
    app.document.value=name;
    await app.liftActions.pin();
    await plate(app,kg,"1");
    fields(app,{"input:invalid":null,"#stretchName":{value:name},"#stretchRows":{lastElementChild:{scrollIntoView(){}}}});
    app.stretchActions.editStretch();
    app.stretchActions.addStretch("E01");
    await app.stretchActions.saveStretch();
  }
  const saved=await db.read();
  assert.equal(saved.stretchRoutines.length,2);
  assert.equal(saved.plateInventory[20],1);
  assert.equal(saved.plateInventory[10],1);
  assert.deepEqual(saved.exerciseNotes,{Deadlift:"Deadlift","Back Squat":"Back Squat"});
  await a.refreshDurable();
  assert.deepEqual(a.state.exerciseNotes,saved.exerciseNotes);
  const failed=client({initial:{exerciseNotes:{Deadlift:"Old"},plateInventory:{20:3}},commit:()=>{throw Error("Full");}});
  failed.liftActions.openExercise("Deadlift");
  failed.document.value="New";
  await assert.rejects(failed.liftActions.pin(),/Full/);
  await plate(failed,20,"0");
  assert.equal(failed.state.exerciseNotes.Deadlift,"Old");
  assert.equal(failed.state.plateInventory[20],3);
});

test("Strong decimal seconds, multiword aliases, Chinese timed prescriptions and Android sharing failures",async()=>{
  const result=parseImportCsv("Date,Exercise Name,Weight,Reps,Seconds\n2026-01-01,Plank,0,,45.0\n2026-01-01,Curl,10,5,0.0");
  assert.deepEqual(result.sets.map(s=>s.seconds),[45,0]);
  for(const q of ["pigeon stretch","90/90 stretch"]) assert.match(client().moveRows(q),/moveCard/);
  assert.match(client().liftPicker("shoulder press"),/Overhead Press/);
  assert.ok(matchesExercise("bb hamstring","Barbell Romanian Deadlift"));
  const zh=client({initial:{lang:"zh-Hant"}});
  assert.equal(zh.rxLabel("3 × 25s/side"),"3 組 × 25 秒/側");
  const android=client({native:{shareText:()=>false}});
  android.settingsActions.openCsv();
  assert.doesNotMatch(android.ui.sheet.html,/pickCsv/);
  await android.settingsActions.exportBackup("csv");
  assert.match(android.ui.sheet.title,/Sharing failed/);
  assert.ok(!android.ui.toasts.includes("CSV exported"));
});
