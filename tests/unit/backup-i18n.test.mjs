import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { data, read } from "./_fixtures.mjs";
import { alertEvent, client, date, lift, memoryIDB, recoveryStorage, tabs } from "./_harness.mjs";
import * as store from "../../web/src/core/store.js";

test("Legacy trip dates opt in on v2 migration, existing database read and either v3 restore",async()=>{
  const expected={ski:true,racket:false};
  assert.deepEqual(store.migrateV2({skiDate:date}).sportPacks,expected);
  const old={...store.migrateV2(),skiDate:date};
  delete old.sportPacks;
  const app=client({indexedDB:memoryIDB(old),storage:recoveryStorage()});
  await app.loadStore();
  assert.deepEqual(app.state.sportPacks,expected);
  for (const schema of ["goodstretch.backup.v3","stretchguy.backup.v3"]) {
    const restored=app.validateBackup({schema,state:old});
    assert.deepEqual(restored.sportPacks,expected);
    assert.deepEqual(app.validateBackup({schema,state:{...old,skiDate:""}}).sportPacks,{ski:false,racket:false});
    for (const sportPacks of [null,[],{},true,{ski:1,racket:false},{ski:true,racket:"no"}])
      assert.throws(()=>app.validateBackup({schema,state:{...old,sportPacks}}),/Invalid GoodStretch backup/);
  }
  assert.ok(!Object.hasOwn(old,"sportPacks"));
});

test("v4 local backup restore cancels native timers and ignores imported countdowns",async()=>{
  const cancelled=[],app=client({native:{cancelTimer:(...args)=>cancelled.push(args)}});
  app.state.agentConfig={token:"private-token"};
  app.state.timer={gen:6}; app.state.rest={gen:7};
  assert.doesNotMatch(app.backupJSON(),/private-token/);
  await app.restore(app.validateBackup(JSON.parse(app.backupJSON())));
  assert.deepEqual(cancelled,[["rest",0],["hold",0]]);
  assert.equal(app.state.rest,null);
  assert.equal(app.state.timer,null);
});

test("GoodStretch restores legacy v3 JSON and exports only the current schema",async()=>{
  const {a,db}=await tabs();
  const legacy=JSON.parse(JSON.stringify({schema:"stretchguy.backup.v3",
    state:{...store.migrateV2(),theme:"dark",sets:[lift("Bench")]}}));
  assert.throws(()=>a.validateBackup({...legacy,schema:"other.backup.v3"}),/Invalid GoodStretch backup/);
  assert.throws(()=>a.validateBackup({...legacy,state:{...legacy.state,sets:[null]}}),/Invalid GoodStretch backup/);
  await a.restore(a.validateBackup(legacy));
  const restored=await db.read();
  assert.deepEqual(restored.sets,legacy.state.sets);
  assert.equal(restored.theme,"dark");
  const exported=JSON.parse(a.backupJSON());
  assert.equal(exported.schema,"goodstretch.backup.v3");
  assert.deepEqual(a.validateBackup(exported).sets,restored.sets);
});

test("V4A3 invalid nested backups and failed index dry runs cannot mutate live or durable history",async()=>{
  let commits=0;
  const app=client({initial:{sets:[lift("Bench")]},commit:async()=>commits++});
  const original=structuredClone(app.state);
  const valid={assessments:alertEvent.meta,events:alertEvent,sets:lift("Curl"),
    routines:{name:"Routine",names:["Curl"]},custom:{exercise:"Curl",rest:90,timed:false,tags:[]}};
  const bad=[];
  for (const [key,row] of Object.entries(valid)) {
    for (const rows of [[null],[2],[row,row],[{...row,id:" "}],[{...row,date:"2026-02-30"}]])
      bad.push({[key]:rows});
  }
  bad.push({events:[{...alertEvent,meta:null}]},{sets:[{...lift("Bench"),id:alertEvent.id}],events:[alertEvent]},
    {workout:["Bench"],drafts:{"ex:Bench":[null]}});
  for (const change of bad) {
    await assert.rejects(app.restore({...original,...change}));
    assert.deepEqual(app.state,original);
    assert.deepEqual(app.live.sets,original.sets);
    assert.equal(commits,0);
  }
});
test("V4A3 legacy map validation rejects malformed entries before any replace",async()=>{
  let writes=0;
  const app=client({commit:async()=>writes++});
  const original=structuredClone(app.state);
  for (const key of ["checkedMoves","postureChecked","checkedHabits","liftQueue","liftGroups","completedDays","drafts"]) {
    const k=key==="checkedMoves" ? "d-1" : date;
    for (const value of [null,[],1,{[k]:[42]},{[k]:null},...(key==="drafts" ? [] : [{[k]:{}}])]) {
      const state={...original,[key]:value};
      assert.throws(()=>app.validateBackup({schema:"goodstretch.backup.v3",state}),/Invalid GoodStretch backup/);
      await assert.rejects(app.restore(state),/Invalid GoodStretch backup/);
    }
  }
  assert.equal(writes,0);
  assert.deepEqual(app.state,original);
  await app.restore({...original,checkedMoves:{"d-1":["E01"]},drafts:{"ex:Bench":[{reps:5}]},
    completedDays:{1:"gentle"},liftGroups:{[date]:[["Bench","Curl"]]}});
  assert.equal(writes,1);
});

test("Legacy backup fields are discarded while local preferences are validated",async()=>{
  const app=client();
  const backup={...app.state,agentConfig:{token:"obsolete"},adviceList:[null],digest:{future:true},
    cursor:7,bridgeId:"unused",outbox:["obsolete"],sets:[lift("Bench")]};
  for (const field of ["theme","sensitivity","skiDate"])
    assert.throws(()=>app.validateBackup({schema:"goodstretch.backup.v3",state:{...backup,[field]:"constructor"}}));
  await app.restore(backup);
  assert.deepEqual(app.live.sets,[lift("Bench")]);
  assert.doesNotMatch(app.backupJSON(),/agentConfig|outbox|bridgeId|adviceList|digest|cursor|obsolete/);
});

test("Language setting switches between English and Traditional Chinese, persists in backups, and translates all views", async () => {
  assert.equal(store.migrateV2().lang,"en");
  const app = client({initial:{sportPacks:{ski:true,racket:true}}});
  app.settingsSheet();
  assert.equal(app.ui.sheet.title,"Settings");
  assert.match(app.ui.sheet.html,/id="lang".*value="en" selected>English<\/option>.*value="zh-Hant" >繁體中文<\/option>/s);

  // Switch to Traditional Chinese in Settings
  app.changeSetting({target:{id:"lang",value:"zh-Hant"}});
  assert.equal(app.state.lang,"zh-Hant");
  assert.equal(app.document.documentElement.lang,"zh-Hant");
  assert.equal(app.document.title,"GoodStretch · 伸展與活動度訓練");

  // Settings, Safety, Today, Moves, Progress, Lift all render localized copy
  app.settingsSheet();
  assert.equal(app.ui.sheet.title,"設定");
  assert.match(app.ui.sheet.html,/外觀主題.*語言.*訓練模式.*專項運動套件.*資料與備份/s);
  app.safetySheet();
  assert.equal(app.ui.sheet.title,"開始之前");
  assert.match(app.ui.sheet.html,/id="lang"/);

  const todayHtml = app.todayView();
  assert.match(todayHtml,/仰躺骨盆傾斜/);
  assert.match(todayHtml,/地墊模式/);
  assert.match(todayHtml,/完成 ✓/);
  assert.equal(app.compactRx({id:"S01",hold:4,rx:"3 sets × 6–8 reps/side"}),"3×6–8/側 · 4秒 下放");
  assert.equal(app.copy("drop to E07"),"drop to 靠牆直坐屈膝抬腿（L1）");

  const movesHtml = app.movesView();
  assert.match(movesHtml,/搜尋動作/);
  assert.match(movesHtml,/抬腿靠牆 360° 呼吸/);
  // Bilingual search matches both English and Traditional Chinese
  assert.match(app.moveRows("Airplane"),/髖關節飛機式/);
  assert.match(app.moveRows("飛機"),/髖關節飛機式/);

  const progressHtml = app.progressView();
  assert.match(progressHtml,/本週目標/);
  assert.match(progressHtml,/每日狀態檢視/);
  assert.match(progressHtml,/日常習慣/);

  const liftHtml = app.liftView();
  assert.match(liftHtml,/今日/);
  assert.match(liftHtml,/訓練分析/);
  assert.match(app.liftPicker("Squat"),/槓鈴背蹲舉/);
  assert.match(app.liftPicker("深蹲"),/澤奇深蹲/);
  // Canonical exercise IDs stay English for data compatibility
  assert.match(app.liftPicker("深蹲"),/data-value="Zercher Squat"/);

  // Backup validation accepts en, zh-Hant, and legacy missing lang; rejects invalid values
  const saved = app.validateBackup(JSON.parse(app.backupJSON()));
  assert.equal(saved.lang,"zh-Hant");
  const legacy = structuredClone(saved);
  delete legacy.lang;
  assert.doesNotThrow(() => app.validateBackup({schema:"goodstretch.backup.v3",state:legacy}));
  for (const bad of ["fr","zh-Hans",123,"constructor"]) {
    assert.throws(() => app.validateBackup({schema:"goodstretch.backup.v3",state:{...saved,lang:bad}}),/無效的 GoodStretch 備份檔案/);
  }
  await app.restore(saved);
  assert.equal(app.state.lang,"zh-Hant");
  assert.equal(app.document.documentElement.lang,"zh-Hant");

  // Switch back to English
  app.changeSetting({target:{id:"lang",value:"en"}});
  assert.equal(app.state.lang,"en");
  assert.equal(app.document.documentElement.lang,"en");
  app.settingsSheet();
  assert.equal(app.ui.sheet.title,"Settings");
});

test("Compiled Traditional Chinese locale covers all catalog entries and wires into index.html, sw.js and motion HUD", () => {
  const localeBox = {window:{}};
  vm.runInNewContext(read("dist/locales/zh-Hant.js"),localeBox);
  const pack = localeBox.window.GOODSTRETCH_LOCALES["zh-Hant"];
  assert.ok(pack && typeof pack === "object");
  for (const id of Object.keys(data.exercises)) {
    assert.ok(pack.exercises[id]?.name && pack.exercises[id]?.cueShort, `Missing zh-Hant exercise ${id}`);
  }
  for (const r of data.quickRoutines) {
    assert.ok(pack.quickRoutines[r.id]?.title && pack.quickRoutines[r.id]?.summary, `Missing zh-Hant routine ${r.id}`);
  }
  for (const h of data.habits) {
    assert.ok(pack.habits[h.id]?.title && pack.habits[h.id]?.desc, `Missing zh-Hant habit ${h.id}`);
  }
  for (const p of data.skiProgram.phases) {
    assert.ok(pack.skiPhases[p.id]?.label && pack.skiPhases[p.id]?.short, `Missing zh-Hant ski phase ${p.id}`);
  }
  const html = read("dist/index.html");
  assert.ok(html.includes('<script src="locales/zh-Hant.js"></script>'));
  const sw = read("dist/sw.js");
  assert.ok(sw.includes('const LOCALE_ASSETS = ["locales/zh-Hant.js"];'));
  const manifest = JSON.parse(read("dist/motion/manifest.json"));
  const labels = new Set(Object.values(manifest).flatMap(c => Object.values(c.labels || {})));
  for (const label of labels) assert.ok(pack.hud[label], `Missing zh-Hant motion HUD label: ${label}`);
});
