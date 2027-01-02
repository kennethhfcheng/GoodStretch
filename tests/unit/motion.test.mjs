import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { data, read } from "./_fixtures.mjs";
import { client, date, lift, plan } from "./_harness.mjs";

test("All five quick routines resolve to shipped motion variants with no pack required",()=>{
  const appData=JSON.parse(read("dist/index.html").split("window.APP_DATA = ")[1].split(";</script>")[0]);
  const sandbox={window:{},location:{protocol:"file:"},document:{addEventListener(){}},addEventListener(){}};
  vm.runInNewContext(read("dist/motion/player.js"),sandbox);
  const motion=sandbox.window.StretchMotion;
  const app=client({appData,motion});
  const expected={
    morning:["E04","U03","U01","E06","E05"],posture:["U04","U03","U01","U02"],
    unwind:["E02","E06","E03","E01"],squat:["S06","S02","E06","E10","E03","E01"],bench:["U01","U03","U02"]
  };
  assert.deepEqual(appData.quickRoutines,data.quickRoutines);
  assert.deepEqual(data.quickRoutines.map(r=>r.id),Object.keys(expected));
  const ui=client();
  ui.sheetActions.sessions();
  for (const {id,title} of data.quickRoutines) {
    for (const html of [ui.ui.sheet.html]) assert.ok(html.includes(title.replaceAll("&","&amp;")),title);
    const s=app.sessionFor(id,{date,events:[],sets:[]});
    assert.notEqual(s.src,"lb");
    assert.deepEqual(s.moves.map(m=>m.id),expected[id]);
    for (const m of s.moves) {
      assert.ok(appData.exercises[m.id] && motion.has(m.id,m.variant),id+" "+m.id+" "+m.variant);
      assert.equal(m.rx.includes("/side"),!!motion.workingSide(m.id),m.id);
    }
  }
  assert.match(ui.movesView(),/Hip Airplane.*Ankle Glides/s);
  for(const liftName of ["Bench Press","Push-Up","Barbell Row","Pull-Up"]) assert.equal(plan(liftName)[0].id,"bench");
  for(const name of ["Rowing / Erg","Leg Press","Leg Curl"]) assert.equal(plan(name)[0].id,"lb");
  for(const id of ["squat","unwind"]) {
    app.state.sensitivity="flexion";
    const s=app.sessionFor(id,{date,events:[],sets:[]});
    assert.ok(!s.moves.some(m=>m.id==="E03") && s.moves.some(m=>m.id==="E01"));
  }
});

test("motion shell loads the player before UI and excludes obsolete image assets", () => {
  const html=read("dist/index.html");
  const player=html.indexOf('<script src="motion/player.js"></script>');
  assert.ok(player>html.indexOf("window.APP_DATA = ") && player<html.indexOf("window.StretchMotion"));
  assert.doesNotMatch(html,/data-value="form"|data-form-src|art\//);
  assert.doesNotMatch(html,/StretchAnimator|animator\.js|<canvas data-ex/);
  assert.ok(Buffer.byteLength(html)<300000);
  const sw=read("dist/sw.js");
  const shell=JSON.parse(sw.match(/const ASSETS = (\[[\s\S]+?\]);/)[1]);
  const style=html.match(/<link rel="stylesheet" href="(styles\.css\?v=[a-f\d]{12})">/)[1];
  assert.ok(shell.includes(style) && read("dist/styles.css").includes(".stageWrap"));
  assert.ok(["player.js","manifest.json","LICENSES.txt"].every(name=>shell.includes("motion/"+name)));
  assert.doesNotMatch(sw,/animator\.js|prescriptions\.json|gifs/);
});

test("Timeline markers cover every frame of each locked prescription", () => {
  const manifest=JSON.parse(read("dist/motion/manifest.json"));
  const rx=JSON.parse(read("data/motion/prescriptions.json")).exercises;
  const scheduled={S04:"static",U02:"swimmer",U03:"open-book",S05:"alternating",S01:"split",E04:"standard"};
  for(const [code,variant] of Object.entries(scheduled)) {
    const expected=rx[code].variants.find(v=>v.id===variant), actual=manifest[code];
    assert.equal(actual.variant,variant);
    assert.equal(actual.duration,expected.duration);
    assert.deepEqual(actual.phases,expected.phases.map(p=>[p.start,p.end,p.action]));
    for (const {action} of expected.phases) assert.match(actual.labels[action],/^[A-Z]/);
    for(let i=0;i<actual.duration*30;i++)
      assert.equal(actual.phases.filter(([a,b])=>a<=i/30 && i/30<b).length,1);
  }
});

test("52 editorial cards route only to matching or duration-compatible motion",()=>{
  const source=JSON.parse(read("web/data/exercises.json"));
  const editorial=JSON.parse(read("data/motion/editorial.json"));
  const built=JSON.parse(read("dist/index.html").split("window.APP_DATA = ")[1].split(";</script>")[0]);
  const manifest=JSON.parse(read("dist/motion/manifest.json"));
  const context={window:{},location:{protocol:"file:"},document:{addEventListener(){}},addEventListener(){}};
  vm.runInNewContext(read("dist/motion/player.js"),context);
  const motion=context.window.StretchMotion;
  const totals={exact:0,extended:0,poster:0}, seen=new Set();
  const at=(root,path)=>path.slice(1).split("/").reduce((obj,k)=>obj[k],root);
  for(const [id,{sources}] of Object.entries(editorial)){
    for(const [path,variant] of Object.entries(sources)){
      assert.equal(at(source,path).id,id);
      assert.deepEqual(at(built,path),{...at(source,path),variant});
      seen.add(path);
      const key=id==="E11"?id+"-"+variant:id;
      const exact=manifest[key]?.variant===variant;
      const extended=({E03:"hug-30",E06:"kneel-30"})[id]===variant;
      assert.equal(motion.has(id,variant),exact||extended,path);
      totals[exact?"exact":extended?"extended":"poster"]++;
    }
  }
  assert.equal(seen.size,52);
  assert.equal(Object.keys(manifest).length,23);
  for (const registry of ["registry","registry_female"]) {
    const keys=Object.keys(JSON.parse(read("data/motion/"+registry+".json")));
    assert.deepEqual(keys.sort(),Object.keys(manifest).sort());
  }
  assert.deepEqual(totals,{exact:37,extended:5,poster:10});
  assert.equal(motion.has("E10","progressed"),true);
  for(const [id,variant] of Object.entries({E04:"small-range",S02:"free",S03:"phase2-ankle-25",S04:"hover-60",E10:"standard",E02:"tiny",S06:"weighted",E08:"advanced"}))
    assert.equal(motion.has(id,variant),false);
  assert.equal(motion.has("E10","half-height"),false);
  assert.equal(motion.has("S04","hover-75"),false);
  for(const key of Object.keys(manifest)){
    const code=key.slice(0,3);
    assert.equal(motion.has(code),true);
    assert.equal(motion.has(code,"unknown"),false);
  }
});


for (const [id,variant,qualifier] of [
  ["S03","phase1-knee-20","knee lever"],["S02","fingertip-wall","fingertip wall"],
  ["E04","small-range","small-range"],["E10","half-height","half-height"],
  ["S04","hover-60","heel hovers"],["S04","hover-75","heel hovers"]
]) test(id+" preserves "+variant+" in the Today prescription",()=>{
  const {compactRx}=client();
  const move=[...data.gentleDay.moves,...data.skiProgram.phases.flatMap(p=>p.moves)].find(m=>m.id===id);
  const label=compactRx({...move,variant});
  assert.ok(label.includes(qualifier),label);
  assert.ok(label.includes("×"));
});
for(const [card,sport,id,variant] of [
  ["squat","Back Squat","E03","hug-30"],["squat","Back Squat","E06","kneel-30"],
  ["tennis","Tennis","E06","kneel-30"]
]) test(card+" maps "+id+" to a 30 second breathing hold",()=>{
  const app=client({initial:{sportPacks:{ski:false,racket:true}}});
  const session=app.sessionFor(card,{date,events:[],sets:[lift(sport)]});
  const move=session.moves.find(m=>m.id===id);
  assert.deepEqual([move.variant,move.hold,app.compactRx(move)],[variant,30,id==="E06" ? "1×30s/side" : "1×30s"]);
});

test("Published player switches all 23 MP4s and posters between Bright/Dim and Male/Female",async()=>{
  const dataset={};
  const video={setAttribute(){},hasAttribute(){return false;},removeAttribute(){},pause(){},load(){}};
  const layer={querySelector:s=>s==="video" ? video : {style:{}},dataset:{},remove(){}};
  const wrap={dataset:{view:"motion"},isConnected:true,closest(){},querySelector:s=>s===".stage" ? {append(){}} : null};
  const context={window:{},location:{protocol:"file:"},AbortController,addEventListener(){},
    document:{documentElement:{dataset},addEventListener(){},createElement:()=>layer},
    requestAnimationFrame(){},cancelAnimationFrame(){}};
  vm.runInNewContext(read("dist/motion/player.js"),context);
  const motion=context.window.StretchMotion;
  const hash=path=>createHash("sha256").update(readFileSync(new URL("../../dist/"+path,import.meta.url))).digest("hex");
  const manifest=JSON.parse(read("dist/motion/manifest.json"));
  const registries={
    male:JSON.parse(read("data/motion/registry.json")),
    female:JSON.parse(read("data/motion/registry_female.json"))
  };
  assert.equal(Object.keys(manifest).length,23);
  for (const [key,item] of Object.entries(manifest)) {
    Object.assign(wrap.dataset,{code:key.slice(0,3),mode:item.variant});
    for (const [figure,theme] of [["male","dark"],["male","light"],["female","light"],["female","dark"]]) {
      Object.assign(dataset,{figure,theme});
      const entry=registries[figure][key];
      const expected=theme==="light" ? entry.bright : entry;
      const base="motion/"+(figure==="female" ? "female/" : "")+(theme==="light" ? "bright/" : "")+key;
      await motion.mount(wrap,()=>assert.fail("Unexpected fallback for "+base));
      assert.equal(video.src,base+".mp4");
      assert.equal(video.poster,base+"-poster.webp");
      assert.equal(motion.poster(wrap.dataset.code,item.variant),video.poster);
      assert.equal(hash(video.src),expected.src);
      assert.equal(hash(video.poster),expected.poster);
    }
  }
});

test("Light plates fall back independently for each figure and only use matching posters",()=>{
  const item=JSON.parse(read("dist/motion/manifest.json")).E02;
  delete item.figures.female.bright;
  const dataset={figure:"male",theme:"light"};
  const context={window:{},location:{protocol:"file:"},document:{documentElement:{dataset},addEventListener(){}},addEventListener(){}};
  vm.runInNewContext(read("web/src/ui/motion-player.js").replace("/*FILE_MANIFEST*/{}",JSON.stringify({E02:item})),context);
  const motion=context.window.StretchMotion;
  assert.equal(motion.poster("E02"),item.figures.male.bright.poster);
  dataset.figure="female";
  assert.equal(motion.poster("E02"),item.figures.female.poster);
  dataset.theme="dark";
  dataset.figure="male";
  assert.equal(motion.poster("E02"),item.poster);
});

test("Moves retain technical search terms and omit the video toggle when unavailable",()=>{
  const appData=structuredClone(data);
  delete appData.exercises.E02.video;
  const app=client({appData});
  assert.match(app.moveRows("Supine Pelvic Tilts"),/Pelvic Tilts/);
  const today=app.todayView();
  assert.match(today,/class="stageBar".*data-action="stageView" data-value="motion".*data-action="startAuto"/);
  assert.doesNotMatch(today,/data-action="stageView" data-value="video"/);
});
