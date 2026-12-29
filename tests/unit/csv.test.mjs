import test from "node:test";
import assert from "node:assert/strict";
import { client, date, lift, session } from "./_harness.mjs";
import * as rules from "../../web/src/core/rules.js";
import * as csv from "../../web/src/io/csv.js";

test("FitNotes BOM, escaped quote, quoted newline, pounds, notes, time and duplicates", () => {
  const text = '\uFEFFDate,Exercise,Category,Weight (lbs),Reps,Time,Comment\r\n'+
    '2026-12-23,"Bench Press, ""A""",Chest,100,5,1:02:03,"hello\r\nthere"\r\n'+
    '2026-12-23,Tennis,Sport,,,32:11,\r\n2026-12-23,Tennis,Sport,,,32:11,\r\n';
  const result = csv.previewFitNotes(text);
  assert.equal(result.summary,"3 sets · 1 workout · 0 duplicates · 0 PRs");
  assert.equal(result.sets[0].weightKg,45.359);
  assert.deepEqual(result.sets[0].tags,["bench","push"]);
  assert.equal(result.sets[0].notes,"hello\r\nthere");
  assert.equal(result.sets[0].seconds,3723);
  assert.equal(result.sets[1].seconds,1931);
  assert.equal(new Set(result.sets.map(s => s.id)).size,3);
  assert.equal(csv.previewFitNotes(text,result.sets).duplicates,3);
  const output = csv.exportFitNotes(result.sets);
  assert.equal(output.split("\r\n")[0],"Date,Exercise,Category,Weight (kgs),Reps,Distance,Distance Unit,Time");
  assert.ok(csv.parseCSV(output).every(row => row.length === 8));
  assert.equal(csv.previewFitNotes(output,result.sets).sets.length,0);
  assert.equal(csv.previewFitNotes(output).sets[0].exercise,'Bench Press, "A"');
});
test("alternate weight columns, duration seconds, invalid rows and mobility opt-in", () => {
  for (const [header,value] of [["Weight (kg)","45.359"],["Weight,Weight Unit","100,lbs"]]) {
    const p = csv.previewFitNotes(`Date,Exercise,${header},Reps,Time,Notes\n${date},Deadlift,${value},8,120,warmup\n2026-02-30,Bad,1`);
    assert.equal(p.sets[0].weightKg,45.359);
    assert.equal(p.sets[0].seconds,120);
    assert.equal(p.prs,0);
    assert.equal(p.invalid,1);
    assert.deepEqual(p.sets[0].tags,["hinge","axial","pull"]);
  }
  assert.equal(csv.parseCSV(csv.exportFitNotes([])).length,1);
  assert.equal(csv.parseCSV(csv.exportFitNotes([],[session("squat")])).length,2);
});

test("A6/A8 optional Comment preserves warmups and notes across undo and reimport", () => {
  const set = {...lift("Bench"),warmup:true,notes:'Slow, "steady"\nnext'};
  const text = csv.exportFitNotes([set],[],true);
  assert.equal(csv.parseCSV(text)[0][8],"Comment");
  const first = csv.previewFitNotes(text).sets[0];
  const working = {...set,warmup:false,notes:"After warmup"};
  const roundTrip = csv.previewFitNotes(csv.exportFitNotes([working],[],true)).sets[0];
  assert.equal(roundTrip.warmup,false);
  assert.equal(roundTrip.notes,working.notes);
  assert.equal(first.notes,set.notes);
  assert.ok(first.warmup);
  assert.equal(csv.previewFitNotes(text,[first]).duplicates,1);
  const events = [{k:"delete",ref:first.id}];
  const second = csv.previewFitNotes(text,[],events).sets[0];
  assert.notEqual(first.id,second.id);
  assert.deepEqual(rules.activeRecords(events,[first,second]).sets,[second]);
});

test("A8 replacing a deleted warmup distinguishes equal working sets and normalized notes", () => {
  const pair = [true,false].map(warmup => ({...lift("Bench"),warmup,notes:"Pause"}));
  const text = csv.exportFitNotes(pair,[],true);
  const [warmup,working] = csv.previewFitNotes(text).sets;
  assert.doesNotMatch(warmup.id,/pause/i);
  assert.notDeepEqual([warmup.id,working.id],csv.previewFitNotes(csv.exportFitNotes(pair)).sets.map(s => s.id));
  const events = [{k:"delete",ref:warmup.id}];
  const restored = csv.previewFitNotes(text,[{...working,notes:" PAUSE "}],events);
  assert.equal(restored.duplicates,1);
  assert.deepEqual(restored.sets.map(s => s.warmup),[true]);
  assert.notEqual(restored.sets[0].id,warmup.id);
  assert.equal(csv.previewFitNotes(text,[{...working,notes:"different"}]).duplicates,0);
  assert.equal(csv.previewFitNotes(csv.exportFitNotes(pair),[warmup,working]).duplicates,2);
  const explicit = csv.previewFitNotes(`Date,Exercise,Reps,Warmup\n${date},Bench,5,yes\n${date},Bench,5,no`);
  assert.deepEqual(explicit.sets.map(s => s.warmup),[true,false]);
});

test("Round 3 warmups on separate devices use independent deterministic occurrence IDs",()=>{
  const get=flag=>csv.previewFitNotes("Date,Exercise,Reps,Weight,Warmup\n"+date+",Bench,5,100,"+flag).sets[0];
  assert.notEqual(get("yes").id,get("no").id);
  assert.equal(get("yes").id,get("true").id);
  assert.equal(get("no").id,get("false").id);
});

test("v4 .fitnotes SQLite callback previews and atomically imports sets, exercises and metrics",async()=>{
  const commits=[], app=client({commit:async (_,changes)=>commits.push(structuredClone(changes))});
  const payload={ok:true,warnings:["<unsafe>"],exercises:[{exercise:"New squat",category:"Legs"}],
    sets:[{...lift("New squat"),id:"fit:db:20",seconds:0,warmup:true,notes:"clean"}],
    metrics:[{date,ref:"bodyweight",unit:"kg",value:71}]};
  app.receive(JSON.stringify(payload));
  assert.equal(commits.length,0);
  assert.match(app.ui.sheet.html,/1 measurements/);
  assert.doesNotMatch(app.ui.sheet.html,/<unsafe>/);
  await Promise.all([app.settingsActions.commitImport(),app.settingsActions.commitImport()]);
  assert.equal(commits.length,1);
  assert.deepEqual(commits[0].events.map(e=>e.k),["set","metric"]);
  assert.equal(commits[0].prefs.custom[0].exercise,"New squat");
  assert.equal(app.live.sets[0].warmup,true);
  assert.equal(app.live.sets[0].notes,"clean");
  const repeat=app.previewBackup(payload);
  assert.equal(repeat.sets.length+repeat.metrics.length+repeat.custom.length,0);
  const failed=client({commit:async()=>{throw Error("quota");}});
  failed.receive(payload);
  await assert.rejects(failed.settingsActions.commitImport(),/quota/);
  assert.equal(failed.live.sets.length+failed.live.events.length+failed.state.custom.length,0);
});

test("P1-17 timed and untimed mobility CSV rows survive FitNotes preview",()=>{
  for (const meta of [false,true]) {
    const rows=[{...session("lb"),meta:{seconds:3723.2,title:"Hip, back"}},session("ski")];
    const text=csv.exportFitNotes([],rows,meta);
    assert.match(text,/01:02:03/);
    const preview=csv.previewFitNotes(text);
    assert.equal(preview.invalid,0);
    assert.deepEqual(preview.sets.map(s=>s.seconds),[3723,1]);
  }
});

test("V4A8 unknown FitNotes distance units never contribute pace or kilometres",()=>{
  const app=client(), run={date,exercise:"Running",distance:5,seconds:1500};
  for (const distanceUnit of [undefined,"","furlongs"]) {
    const {sets}=app.previewBackup({ok:true,exercises:[],metrics:[],sets:[{...run,distanceUnit}]});
    assert.equal(app.cardioPace(sets[0]),"");
    assert.equal(app.metricValue(sets,"Distance"),null);
  }
  assert.equal(app.cardioPace({...run,distance:1000,distanceUnit:"yd",seconds:914}),"16:40/km");
});

test("CSV neutralizes formula prefixes in exercise, category and notes",()=>{
  for (const prefix of ["=","+","-","@","\t=","  +"]) {
    const cell = prefix+"Some, text";
    const [,row] = csv.parseCSV(csv.exportFitNotes([{...lift(cell),category:cell,notes:cell}],[],true));
    for (const index of [1,2,8]) assert.equal(row[index],"'"+cell);
    assert.equal(row[4],"5");
  }
});
