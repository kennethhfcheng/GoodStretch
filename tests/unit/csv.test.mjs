import test from "node:test";
import assert from "node:assert/strict";
import { client, date } from "./_harness.mjs";
import { parseBackup, serializeBackup } from "../../web/src/core/backup.js";
import { MAX_CSV_BYTES, exportLiftCsv, parseCsv, parseImportCsv, serializeCsv } from "../../web/src/core/csv.js";

test("RFC 4180 quoting preserves nested quotes, empty columns and line endings, rejects malformed or oversized input",()=>{
  const rows=[["A","B","C"],["a,b",'text "in" quotes',"a\r\nb\nc"],["",""," "]];
  assert.deepEqual(parseCsv("\ufeff"+serializeCsv(rows)+"\r\n"),rows);
  assert.deepEqual(parseCsv('a,b\n"a""b",\n'),[["a","b"],['a"b',""]]);
  for (const raw of ['"truncated','"hi"x','un"quoted']) assert.throws(()=>parseCsv(raw),/Invalid CSV/);
  assert.throws(()=>parseImportCsv("foo,bar\n1,2"),/Unsupported/);
  assert.throws(()=>parseCsv("x".repeat(MAX_CSV_BYTES+1)),/5 MB/);
  assert.throws(()=>parseCsv("界".repeat(2_000_000)),/5 MB/);
});

test("GoodStretch CSV safely round-trips formula prefixes, multiline notes, set tags and cardio",()=>{
  const strength={date,exercise:"=SUM(1,2)",category:"Legs",weightKg:52.5,reps:12,seconds:0,rpe:8.5,tag:"amrap"};
  const sets=["=2+2","@ABC","+10"," -10","\t=1","'@name",'a "quote",\r\nanother line'].map(notes=>({...strength,notes}));
  sets.push({date,exercise:"Run",category:"Cardio",seconds:1800,distance:5,distanceUnit:"km",calories:250,warmup:true});
  const raw=exportLiftCsv(sets);
  assert.ok(raw.startsWith("date,exercise,category,set_order,weight,unit,reps,warmup,rpe,tag,seconds,distance,distance_unit,calories,notes\r\n"));
  assert.match(raw,/"'=SUM\(1,2\)"/);
  for (const r of parseCsv(raw).slice(1,7)) assert.ok(r.at(-1).startsWith("'"));
  const result=parseImportCsv(raw);
  assert.equal(result.format,"GoodStretch");
  assert.equal(result.exercises,2);
  assert.equal(result.invalid,0);
  assert.equal(exportLiftCsv(result.sets),raw);
  assert.equal(parseImportCsv(raw,{existing:sets}).duplicates,sets.length);
});

test("Strong respects default and explicit weight units, set order 1 is working, W is warmup",()=>{
  const csv="Date,Workout Name,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,RPE\n"+
    '2026-02-28 18:33:20,Legs,Back Squat,1,100,6,0,0,"nice, easy",8.5\n'+
    "2026-02-27,Push,Bench,W,20,8,,,,";
  const {format,sets,first,last}=parseImportCsv(csv,{unit:"lbs"});
  assert.equal(format,"Strong");
  assert.equal(first,"2026-02-27");
  assert.equal(last,"2026-02-28");
  assert.equal(sets[0].warmup,false);
  assert.equal(sets[0].setOrder,1);
  assert.equal(sets[0].weightKg,45.359237);
  assert.equal(sets[0].rpe,8.5);
  assert.equal(sets[1].warmup,true);
  assert.equal(parseImportCsv(csv.replace("Weight","Weight (kg)"),{unit:"lbs"}).sets[0].weightKg,100);
  assert.equal(parseImportCsv(csv.replace("Weight","Weight (lbs)")).sets[0].weightKg,45.359237);
});

test("Strong zero distance placeholders survive CSV import, backup and duplicate detection",async()=>{
  const app=client();
  const box={value:"Date,Workout Name,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,RPE\n"+
    "2026-02-28,Legs,Back Squat,1,100,6,0,0,working,8.5"}, preview={};
  app.document.querySelector=sel=>({"#csvText":box,"#csvPreview":preview,"#csvUnit":{value:"kgs"}}[sel] || app.document);
  await app.settingsActions.previewCsv();
  await app.settingsActions.previewCsv("yes",{});
  const {state} = parseBackup(serializeBackup(app.state));
  assert.equal(state.sets.length,1);
  assert.equal(state.sets[0].distance,null);
  state.sets[0].distance=0;
  const legacy = parseBackup(serializeBackup(state)).state;
  assert.equal(legacy.sets[0].distance,null);
  for (const existing of [state.sets,legacy.sets])
    assert.equal(parseImportCsv(box.value,{existing}).duplicates,1);
});

test("Hevy parses headings, named months, set types and timed distance in either unit",()=>{
  const csv="title,start_time,exercise_title,set_index,set_type,weight_kg,reps,distance_km,duration_seconds,rpe,exercise_notes\n"+
    ["warmup","normal","dropset","failure"].map((type,i)=>'Lift,"3 May 2025, 12:00",OHP,'+i+","+type+',20,10,,,9,"a\nb"').join("\n")+
    "\nRun,2025-05-04T00:10:00+08:00,Run,0,normal,,,5,1500,,";
  const {sets,format}=parseImportCsv(csv);
  assert.equal(format,"Hevy");
  assert.equal(sets[0].setOrder,1);
  assert.equal(sets[1].setOrder,2);
  assert.deepEqual(sets.map(s=>s.tag),[undefined,undefined,"dropset","failure",undefined]);
  assert.equal(sets[0].warmup,true);
  assert.equal(sets[1].date,"2025-05-03");
  assert.equal(sets[1].notes,"a\nb");
  assert.equal(sets.at(-1).date,"2025-05-04");
  assert.equal(sets.at(-1).seconds,1500);
  assert.equal(sets.at(-1).distanceUnit,"km");
  const imperial=parseImportCsv(csv.replace("weight_kg","weight_lbs").replace("distance_km","distance_miles"));
  assert.equal(imperial.sets[0].weightKg,9.071847);
  assert.equal(imperial.sets.at(-1).distanceUnit,"mi");
});

test("FitNotes parses durations and pounds, skips invalid dates, numeric fields, shape and unsafe names",()=>{
  const csv="Date,Exercise,Category,Weight (lbs),Reps,Distance,Distance Unit,Time,Comment\n"+
    "2024-02-29,Run,Cardio,,,3,mi,1:02:03,indoors\n"+
    "2025-02-28,Curl,Biceps,10,8,,,,easy\n"+
    ["2025-02-29,Curl,Biceps,10,8,,,,","2025-03-01,X,L,-5,6,,,,","2025-03-01,X,L,5,6.5,,,,",
     "2025-03-01,X,L,,,0,km,1:60,","2025-03-01,__proto__,L,1,1,,,,","not,a,set"].join("\n");
  const {sets,invalid,format}=parseImportCsv(csv);
  assert.equal(format,"FitNotes");
  assert.equal(invalid,6);
  assert.equal(sets[0].seconds,3723);
  assert.equal(sets[1].weightKg,4.535924);
  assert.equal(parseImportCsv(csv.replace("lbs","kgs")).sets[1].weightKg,10);
});

test("Dedupe uses rounded kg and occurrence counts while preserving legitimate repeated sets",()=>{
  const set={date,exercise:"Squat",reps:5,weightKg:50,notes:"low"};
  const raw=exportLiftCsv([set,set,set,{...set,warmup:true},{...set,notes:"high"}]);
  const first=parseImportCsv(raw,{existing:[{...set,weightKg:50.0001},set]});
  assert.equal(first.duplicates,2);
  assert.equal(first.sets.length,3);
  const second=parseImportCsv(raw,{existing:[set,set,...first.sets]});
  assert.equal(second.duplicates,5);
  assert.equal(second.sets.length,0);
});

test("Settings previews without mutation, confirms via logSets, preserves check-ins and registers unknown exercises once",async()=>{
  const app=client({initial:{events:[{k:"assess",id:"prior",date,meta:{id:"a",date}}]}});
  const box={value:"Date,Exercise,Weight (kgs),Reps\n2025-01-01,New lift,40,10\n2025-01-01,New lift,40,10"}, preview={};
  app.document.querySelector=sel=>({"#csvText":box,"#csvPreview":preview,"#csvUnit":{value:"lbs"}}[sel] || app.document);
  await app.settingsActions.previewCsv();
  assert.match(preview.innerHTML,/FitNotes.*<small>Sets to import<\/small> <b>2.*<small>Exercise count<\/small> <b>1/);
  assert.equal(app.live.sets.length,0);
  await app.settingsActions.previewCsv("yes",{});
  assert.equal(app.live.sets.length,2);
  assert.equal(app.live.events.filter(e=>e.k==="set").length,2);
  assert.ok(app.live.events.some(e=>e.id==="prior"));
  assert.deepEqual(app.state.custom.map(x=>x.exercise),["New lift"]);
  assert.match(app.liftPicker(),/New lift/);
  await app.settingsActions.previewCsv();
  assert.match(preview.innerHTML,/<small>Sets to import<\/small> <b>0.*<small>Duplicates skipped<\/small> <b>2/);
  assert.doesNotMatch(preview.innerHTML,/Confirm import/);
});
