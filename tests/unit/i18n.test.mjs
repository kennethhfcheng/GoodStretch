import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { data, read } from "./_fixtures.mjs";
import { client, date, memoryIDB, recoveryStorage } from "./_harness.mjs";
import * as store from "../../web/src/core/store.js";

test("Legacy trip dates opt in on v2 migration, existing database read",async()=>{
  const expected={ski:true,racket:false};
  assert.deepEqual(store.migrateV2({skiDate:date}).sportPacks,expected);
  const old={...store.migrateV2(),skiDate:date};
  delete old.sportPacks;
  const app=client({indexedDB:memoryIDB(old),storage:recoveryStorage()});
  await app.loadStore();
  assert.deepEqual(app.state.sportPacks,expected);
});

test("Language setting switches between English and Traditional Chinese, and translates all views", async () => {
  assert.equal(store.migrateV2().lang,"en");
  const app = client({initial:{sportPacks:{ski:true,racket:true}}});
  assert.match(app.settingsView(),/Language/);
  assert.match(app.settingsView(),/id="lang".*value="en" selected>English<\/option>.*value="zh-Hant" >繁體中文<\/option>/s);

  // Switch to Traditional Chinese in Settings
  app.changeSetting({target:{id:"lang",value:"zh-Hant"}});
  assert.equal(app.state.lang,"zh-Hant");
  assert.equal(app.document.documentElement.lang,"zh-Hant");
  assert.equal(app.document.title,"GoodStretch · 伸展與活動度訓練");

  // Settings, Safety, Today, Moves, Progress, Lift all render localized copy

  assert.match(app.settingsView(),/外觀主題.*語言.*訓練模式.*專項運動套件.*資料來源與授權條款/s);
  app.safetySheet();
  assert.equal(app.ui.sheet.title,"開始之前");
  assert.match(app.ui.sheet.html,/welcomeLang/);

  const todayHtml = app.todayView();
  assert.match(todayHtml,/仰躺骨盆傾斜/);
  assert.match(todayHtml,/自動/);
  assert.match(todayHtml,/完成 ✓/);
  assert.equal(app.compactRx({id:"S01",hold:4,rx:"3 sets × 6–8 reps/side"}),"3×6–8/側 · 4秒 下放");
  assert.equal(app.copy("drop to E07"),"drop to 靠牆屈膝抬腿");

  const movesHtml = app.movesView();
  assert.match(movesHtml,/搜尋動作/);
  assert.match(movesHtml,/靠牆呼吸/);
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

  // Switch back to English
  app.changeSetting({target:{id:"lang",value:"en"}});
  assert.equal(app.state.lang,"en");
  assert.equal(app.document.documentElement.lang,"en");
  assert.match(app.settingsView(),/Language/);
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
