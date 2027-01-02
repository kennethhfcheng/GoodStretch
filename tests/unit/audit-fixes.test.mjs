import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { read } from "./_fixtures.mjs";
import { alertEvent, client, date, lift, memoryIDB, openTab, recoveryStorage, tabs } from "./_harness.mjs";
import { BACKUP_SCHEMA, parseBackup, serializeBackup } from "../../web/src/core/backup.js";
import { MAX_CSV_BYTES, exportLiftCsv, exportLiftCsvParts, parseCsv, parseImportCsv } from "../../web/src/core/csv.js";
import { migrateV2 } from "../../web/src/core/model.js";
import { localDay } from "../../web/src/core/rules.js";

const ack = {version:1,mode:"full",ts:1};

function fields(app, nodes) {
  const find = app.document.querySelector.bind(app.document);
  app.document.querySelector = key => Object.hasOwn(nodes, key) ? nodes[key] : find(key);
}

// ISS-01: Offline recovery merges explicit offline edits to custom exercises & Lift routines
test("ISS-01 offline recovery merges custom exercises and Lift routines without losing primary items", async () => {
  const primaryCustom = {exercise:"Primary Curl",category:"Biceps",timed:false,rest:90,tags:[]};
  const primaryRoutines = [
    {id:"r1",name:"Push",names:["Flat Barbell Bench Press"]},
    {id:"r2",name:"Leg Day",names:["Back Squat"]}
  ];
  const storage = recoveryStorage();
  const indexedDB = memoryIDB({...migrateV2(),safetyAck:ack,custom:[primaryCustom],routines:primaryRoutines});
  await openTab({storage,indexedDB});

  // Offline tab opens while IDB is unavailable
  const {app:offline} = await openTab({storage});
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date:localDay(),ts:100,redFlags:[]}}]);
  fields(offline,{
    "#customName":{value:"Offline Press"},
    "#customRest":{value:"120"},
    "#customStep":{value:"2.5"},
    "#customCategory":{value:"Shoulders"},
    "#customType":{value:"Strength"}
  });
  await offline.liftActions.saveCustom();
  await offline.liftActions.addLift("Deadlift");
  fields(offline,{"#routineName":{value:"Pull"}});
  await offline.liftActions.saveRoutine();
  // Also update existing routine by name (offline tab did not know r2's ID)
  fields(offline,{"#routineName":{value:"Leg Day"}});
  await offline.liftActions.saveRoutine();

  for (let pass = 0; pass < 2; pass++) {
    const {app} = await openTab({storage,indexedDB});
    assert.deepEqual(app.state.custom.map(x => x.exercise).sort(),["Offline Press","Primary Curl"]);
    assert.equal(app.state.routines.length,3);
    assert.deepEqual(app.state.routines.find(r => r.id === "r1"),primaryRoutines[0]);
    const leg = app.state.routines.find(r => r.id === "r2");
    assert.equal(leg.name,"Leg Day");
    assert.ok(leg.names.includes("Deadlift"));
    assert.ok(app.state.routines.some(r => r.name === "Pull"));
    assert.equal(storage.getItem("goodstretch_v4_fallback"),null);
  }

  // Untouched offline preference edit must not wipe primary custom or routines
  const {app:themeOnly} = await openTab({storage});
  themeOnly.state.theme = "dark";
  await themeOnly.savePrefs("theme");
  const {app:afterTheme} = await openTab({storage,indexedDB});
  assert.equal(afterTheme.state.custom.length,2);
  assert.equal(afterTheme.state.routines.length,3);
});

// ISS-02: Concurrent tabs merge Lift routines via editPref and include routines in sharedPrefs
test("ISS-02 concurrent tabs preserve both Lift routines via editPref and cross-tab refresh", async () => {
  const {a,b,db} = await tabs();
  assert.ok(a.sharedPrefs.includes("routines"));
  assert.ok(a.sharedPrefs.includes("custom"));

  await a.liftActions.addLift("Back Squat");
  await a.saveRoutine("Lower A");

  await b.liftActions.addLift("Flat Barbell Bench Press");
  await b.saveRoutine("Upper B");

  const saved = await db.read();
  assert.deepEqual(saved.routines.map(r => r.name),["Lower A","Upper B"]);

  const rendersBefore = a.ui.renders;
  await a.refreshDurable();
  assert.deepEqual(a.state.routines.map(r => r.name),["Lower A","Upper B"]);
  assert.ok(a.ui.renders >= rendersBefore);
});

// ISS-03: Timed-out IndexedDB write aborts transaction and prevents delayed onsuccess writes
test("ISS-03 timed-out IndexedDB write aborts tx and prevents delayed onsuccess puts", async () => {
  const puts = [];
  let delayedSuccess, activeTx;
  const stores = new Map(["kv","sets","events"].map(n => [n,new Map()]));
  stores.get("kv").set("state",{id:"state",value:migrateV2()});
  const fakeIDB = {
    open() {
      const req = {
        result:{
          objectStoreNames:{contains:k => stores.has(k)},
          createObjectStore:k => stores.set(k,new Map()),
          deleteObjectStore:k => stores.delete(k),
          close(){},
          transaction(_names,mode) {
            const tx = {
              aborted:false,
              abort(){ this.aborted = true; },
              objectStore(name) {
                const map = stores.get(name);
                return {
                  put:row => { puts.push([name,row]); map.set(row.id,row); },
                  clear:() => map.clear(),
                  getAll:() => ({result:[...map.values()]}),
                  get:id => {
                    const r = {result:map.get(id)};
                    if (mode === "readwrite") delayedSuccess = () => r.onsuccess?.();
                    else queueMicrotask(() => r.onsuccess?.());
                    return r;
                  }
                };
              }
            };
            if (mode !== "readwrite") setImmediate(() => tx.oncomplete?.());
            else activeTx = tx;
            return tx;
          }
        },
        transaction:{objectStore:n => ({get:() => ({}),put(){}})}
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  };

  const origSetTimeout = globalThis.setTimeout;
  const app = client({indexedDB:fakeIDB,storage:recoveryStorage()});
  const db = await app.openDatabase();
  const s = await db.read();

  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 4000 ? 15 : ms, ...args);
  try {
    await assert.rejects(db.commit(s,{prefs:{theme:"dark"}}),/timed out/i);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
  assert.equal(activeTx.aborted,true);
  // Fire late onsuccess & oncomplete after timeout rejection — must NOT write
  delayedSuccess?.();
  activeTx.oncomplete?.();
  assert.equal(puts.length,0);
});

// ISS-05: Replay after 3/5 stiffness caution shorter routine stays on Day N without double-advancing
test("ISS-05 replay after 3/5 stiffness caution shorter routine keeps lb-done and does not double-advance currentDay", async () => {
  const today = localDay();
  const app = client({initial:{
    currentDay:4,
    events:[{id:"c1",k:"assess",src:"lb",ref:"c1",date:today,ts:today+"T08:00:00Z",
      meta:{id:"c1",date:today,ts:today+"T08:00:00Z",scale:5,backPain:0,morningStiffness:3,redFlags:[]}}]
  }});
  const initial = app.activeSession();
  assert.equal(initial.card.caution,true);
  assert.equal(initial.gentle,true);
  assert.equal(initial.dayNum,4);

  for (let i = 0; i < initial.moves.length; i++) await app.todayActions.done();
  assert.equal(app.state.currentDay,5);
  assert.equal(app.practice.completed.day,4);

  app.todayActions.replayDay();
  const replay = app.activeSession();
  assert.equal(replay.id,"lb-done");
  assert.equal(replay.dayNum,4);
  assert.equal(replay.card.replayDay,4);
  assert.equal(replay.card.caution,true);
  assert.equal(replay.gentle,true);
  assert.equal(replay.key,"g-4-r1");
  assert.doesNotMatch(app.todayView(),/data-action="sessions"/);

  for (let i = 0; i < replay.moves.length; i++) await app.todayActions.done();
  assert.equal(app.state.currentDay,5);
});

// ISS-06: Backup prefs validation & platePreview guard against invalid barKg
test("ISS-06 parseBackup rejects out-of-bounds prefs and platePreview guards negative barKg", () => {
  const make = extra => JSON.stringify({schema:BACKUP_SCHEMA,state:{events:[],sets:[],...extra}});
  for (const bad of [
    {barKg:-100},{barKg:10001},{barKg:"20"},
    {currentDay:0},{currentDay:999},{currentDay:1.5},{currentDay:"1"},
    {weightStep:0},{weightStep:-5},{weightStep:1001},{weightStep:"2.5"},
    {warmupRest:-1},{warmupRest:3601},{warmupRest:12.5},
    {sportPacks:"bad"},{sportPacks:{ski:"yes"}},{sportPacks:[]}
  ]) {
    assert.throws(() => parseBackup(make(bad), date), /invalid settings/i, JSON.stringify(bad));
  }

  const app = client({initial:{barKg:-100,sets:[{...lift("Back Squat"),date:localDay(),weightKg:100,reps:5}]}});
  assert.equal(app.platePreview(100),"");
  assert.match(app.liftView(),/Back Squat/);
  app.state.barKg = NaN;
  assert.equal(app.platePreview(100),"");
});

// ISS-07: Re-rendering open sheet preserves visible #toast inside <dialog> & Body Undo refreshes HISTORY/GRAPH
test("ISS-07 open sheet re-render keeps visible #toast inside dialog and Body Undo refreshes HISTORY and GRAPH", async () => {
  const toastEl = {id:"toast",hidden:false,parent:null};
  const body = {children:[],append(el){ if (el.parent) el.parent.children = el.parent.children.filter(c => c !== el); el.parent = body; body.children.push(el); }};
  const dlg = {
    open:false,innerHTML:"",scrollTop:0,style:{},children:[],
    classList:{remove(){},toggle(){}},
    showModal(){ this.open = true; },
    close(){ this.open = false; },
    append(el){ if (el.parent) el.parent.children = el.parent.children.filter(c => c !== el); el.parent = dlg; dlg.children.push(el); },
    addEventListener(){},
    querySelector(){ return null; }
  };
  body.append(toastEl);
  const doc = {
    hidden:true,title:"",documentElement:{dataset:{},lang:"en"},activeElement:{matches:() => false},
    body,
    addEventListener(){},
    querySelectorAll(){ return []; },
    querySelector(sel) {
      if (sel === "dialog") return dlg;
      if (sel === "#toast") return toastEl;
      if (sel === "main") return {querySelector(){ return null; }};
      return null;
    }
  };
  const sheetApp = client({doc,realSheets:true});
  sheetApp.sheet("First","<p>One</p>");
  assert.equal(dlg.open,true);
  assert.equal(toastEl.parent,dlg);
  // Re-render while open and toast visible: #toast must stay inside dialog!
  sheetApp.sheet("Second","<p>Two</p>");
  assert.equal(toastEl.parent,dlg);
  // Close moves #toast back to document.body
  sheetApp.closeSheet();
  assert.equal(dlg.open,false);
  assert.equal(toastEl.parent,body);

  // Body Undo on HISTORY and GRAPH tabs
  for (const tab of ["HISTORY","GRAPH"]) {
    const app = client();
    const origFind = app.document.querySelector.bind(app.document);
    app.document.open = true;
    app.document.querySelector = (sel, root) => {
      if (sel === "#bodyweight") return tab === "TRACK" ? {value:"72.5"} : null;
      if (sel === "#bodyfat") return {value:"18"};
      if (sel === '[data-action="bodyTab"]') return {};
      return origFind(sel, root);
    };
    // Provide #bodyweight during saveBody
    let saving = true;
    const prevQuery = app.document.querySelector;
    app.document.querySelector = (sel, root) => {
      if (sel === "#bodyweight") return saving ? {value:"72.5"} : null;
      return prevQuery(sel, root);
    };
    await app.liftActions.saveBody(null,{});
    saving = false;
    app.liftActions.bodyTab(tab);
    assert.ok(typeof app.ui.undo === "function");
    if (tab === "HISTORY") assert.match(app.ui.sheet.html,/72\.5/);
    await app.ui.undo();
    assert.equal(app.live.events.filter(e => e.k === "metric").length,0);
    if (tab === "HISTORY") assert.match(app.ui.sheet.html,/No entries yet/);
    else assert.match(app.ui.sheet.html,/No entries in this period/);
  }
});

// ISS-09: Impossible calendar dates rejected in backups
test("ISS-09 parseBackup rejects impossible calendar dates and accepts valid leap days", () => {
  const make = extra => JSON.stringify({schema:BACKUP_SCHEMA,state:{events:[],sets:[],...extra}});
  const badDates = ["2026-02-29","2026-04-31","2026-13-01"];
  for (const d of badDates) {
    assert.throws(() => parseBackup(make({events:[{id:"e1",k:"habit",date:d}]}), date), /invalid activity/i);
    assert.throws(() => parseBackup(make({events:[{id:"a1",k:"assess",date:"2026-02-28",meta:{id:"a1",date:d}}]}), date), /invalid activity/i);
    assert.throws(() => parseBackup(make({sets:[{id:"s1",exercise:"Squat",date:d,weightKg:80,reps:5}]}), date), /invalid lift set/i);
    assert.throws(() => parseBackup(make({liftQueue:{[d]:["Back Squat"]}}), date), /exercise queue/i);
    assert.throws(() => parseBackup(make({limitDecision:{date:d,choice:"accept"}}), date), /invalid settings/i);
    assert.throws(() => parseBackup(make({safetyReport:{date:d,redFlags:[]}}), date), /invalid settings/i);
    assert.throws(() => parseBackup(make({skiDate:d}), date), /invalid settings/i);
    assert.throws(() => parseBackup(make({lastWelcomeDate:d}), date), /invalid settings/i);
    assert.throws(() => parseBackup(make({lastDate:d}), date), /invalid settings/i);
  }
  const leap = parseBackup(make({
    events:[{id:"e1",k:"habit",date:"2024-02-29"}],
    sets:[{id:"s1",exercise:"Squat",date:"2024-02-29",weightKg:80,reps:5}],
    liftQueue:{"2024-02-29":["Squat"]},
    skiDate:"2024-02-29",
    limitDecision:{date:"2024-02-29",choice:"accept"}
  }), date);
  assert.equal(leap.counts.events,1);
  assert.equal(leap.counts.sets,1);
});

// ISS-11: Lift CSV export respects MAX_CSV_BYTES via bounded header-prefixed parts
test("ISS-11 Lift CSV export splits oversized history into <= 5 MB header-prefixed round-trippable parts", async () => {
  const sample = Array.from({length:8},(_,i) => ({
    date,exercise:"Back Squat",category:"Legs",weightKg:100+i,reps:5,seconds:0,notes:"記錄筆記".repeat(12)+i
  }));
  const parts = exportLiftCsvParts(sample, 400);
  assert.ok(parts.length >= 2);
  const enc = new TextEncoder();
  const imported = [];
  for (const part of parts) {
    assert.ok(enc.encode(part).length <= 400);
    assert.ok(part.startsWith("date,exercise,"));
    const parsed = parseImportCsv(part,{existing:imported});
    assert.equal(parsed.format,"GoodStretch");
    assert.equal(parsed.invalid,0);
    imported.push(...parsed.sets);
  }
  assert.equal(imported.length,sample.length);
  assert.deepEqual(imported.map(s => s.setOrder),[1,2,3,4,5,6,7,8]);

  // Single row larger than cap throws localized error
  assert.throws(() => exportLiftCsvParts([{...sample[0],notes:"x".repeat(500)}], 400), /5 MB/);

  // Real > 5 MB export splits into <= MAX_CSV_BYTES chunks that all parse cleanly
  const bigNote = "a".repeat(1000);
  const large = Array.from({length:5500},(_,i) => ({
    date,exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0,notes:bigNote+i
  }));
  assert.ok(enc.encode(exportLiftCsv(large)).length > MAX_CSV_BYTES);
  const realParts = exportLiftCsvParts(large);
  assert.equal(realParts.length,2);
  let totalImported = 0;
  for (const p of realParts) {
    assert.ok(enc.encode(p).length <= MAX_CSV_BYTES);
    totalImported += parseImportCsv(p).sets.length;
  }
  assert.equal(totalImported,5500);

  // Android multi-part CSV export shows part share sheet instead of failing
  const shared = [];
  const android = client({native:{shareText:(name,text) => { shared.push([name,text.length]); return true; }},
    initial:{sets:large.map((s,i) => ({...s,id:"s"+i,ts:date+"T00:00:00Z"}))}});
  await android.settingsActions.exportBackup("csv");
  assert.match(android.ui.sheet.html,/shareCsvPart.*Share part 1 of 2.*Share part 2 of 2/s);
  android.settingsActions.shareCsvPart("0");
  android.settingsActions.shareCsvPart("1");
  assert.equal(shared.length,2);
  assert.match(shared[0][0],/-part-1\.csv$/);
  assert.match(shared[1][0],/-part-2\.csv$/);
});

// ISS-12: Duplicate recognized CSV headers rejected
test("ISS-12 parseImportCsv rejects duplicate recognized normalized column headers", () => {
  for (const csv of [
    "Date,Exercise,Weight,Weight,Reps\n2026-01-01,Squat,100,20,5",
    "Date,Exercise,Reps,reps\n2026-01-01,Squat,5,8",
    "Date,Exercise,Weight (kg),Weight (kg),Reps\n2026-01-01,Squat,100,50,5",
    "date,Date,exercise,reps\n2026-01-01,2026-01-02,Squat,5"
  ]) {
    assert.throws(() => parseImportCsv(csv), /duplicate column headers/i);
  }
  // Unrecognized extra columns remain harmless
  const ok = parseImportCsv("Date,Exercise,Reps,Unused,Unused\n2026-01-01,Squat,5,a,b");
  assert.equal(ok.sets.length,1);
});

// ISS-14: Late indexedDB.open() closes unmanaged connection after timeout
test("ISS-14 late indexedDB.open() closes connection if open already timed out", async () => {
  let closed = false, pendingReq;
  const fakeIDB = {
    open() {
      pendingReq = {
        result:{close(){ closed = true; }},
        onsuccess:null,onerror:null,onblocked:null,onupgradeneeded:null
      };
      return pendingReq;
    }
  };
  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 4000 ? 15 : ms, ...args);
  try {
    const app = client({indexedDB:fakeIDB,storage:recoveryStorage()});
    await app.openDatabase();
    assert.match(app.ui.warnings[0],/Degraded storage/);
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
  assert.equal(closed,false);
  pendingReq.onsuccess?.();
  assert.equal(closed,true);
});

// ISS-15: LF normalization for packaged text assets & .gitattributes
test("ISS-15 build normalizes packaged text assets to LF and .gitattributes enforces LF", () => {
  const attrs = read(".gitattributes");
  for (const file of ["assets/icons/logo.svg","web/manifest.json","assets/motion/LICENSES.txt","assets/audio/manifest.json"]) {
    assert.ok(attrs.includes(file) && attrs.includes("eol=lf"), `Missing .gitattributes rule for ${file}`);
  }
  for (const file of ["dist/icons/logo.svg","dist/manifest.json","dist/motion/LICENSES.txt","dist/audio/manifest.json"]) {
    assert.ok(!read(file).includes("\r\n"), `${file} contains CRLF`);
  }
  // Verify CRLF source files normalize to exact same LF hash via Python build helpers
  const out = execFileSync("python", ["-c", `
import hashlib, shutil, tempfile
from pathlib import Path
from tools import build_web, motion_assets

root = build_web.ROOT
with tempfile.TemporaryDirectory() as d:
    tmp = Path(d)
    for rel in ("assets/icons/logo.svg", "web/manifest.json", "assets/motion/LICENSES.txt"):
        src = root / rel
        lf_bytes = src.read_text("utf8").replace("\\r\\n", "\\n").encode("utf8")
        crlf_copy = tmp / Path(rel).name
        crlf_copy.write_bytes(lf_bytes.replace(b"\\n", b"\\r\\n"))
        normalized = crlf_copy.read_text("utf8").replace("\\r\\n", "\\n").replace("\\r", "\\n").encode("utf8")
        assert normalized == lf_bytes, rel
        dist_rel = "icons/logo.svg" if rel.endswith("logo.svg") else ("manifest.json" if rel.endswith("manifest.json") else "motion/LICENSES.txt")
        assert hashlib.sha256(normalized).hexdigest() == hashlib.sha256((root / "dist" / dist_rel).read_bytes()).hexdigest(), rel
print("OK")
`], {cwd: new URL("../..", import.meta.url), encoding: "utf8"});
  assert.equal(out.trim(),"OK");
});

// ISS-19: Custom stretch move renders cueArea and How to help button
test("ISS-19 custom stretch move shows cueArea and reachable How to help sheet", () => {
  const app = client({initial:{stretchRoutines:[{
    id:"r1",name:"Custom Flow",moves:[{
      id:"custom:m1",name:"Hip Opener",cue:"Keep ribs stacked and breathe slow",hold:30,rest:15,sets:1,
      video:{id:"dQw4w9WgXcQ"}
    }]
  }]}});
  app.todayActions.choose("custom:r1");
  const html = app.todayView();
  assert.match(html,/<div class="cueArea"><p class="cue">Keep ribs stacked and breathe slow<\/p><\/div>/);
  assert.match(html,/data-action="help" data-value="How to"/);
  assert.doesNotMatch(html,/Make it easier/);
  app.sheetActions.help("How to");
  assert.equal(app.ui.sheet.title,"Hip Opener");
  assert.match(app.ui.sheet.html,/Keep ribs stacked and breathe slow/);
});

// ISS-20: Saving a custom routine deleted in another tab refreshes Quick Routines and shows toast
test("ISS-20 saving a custom routine deleted in another tab shows localized toast and refreshes Quick Routines", async () => {
  const routine = {id:"r1",name:"Desk Break",moves:[{id:"E04",hold:30,sets:1,rest:0}]};
  const {a,b} = await tabs();
  Object.assign(a.state,{safetyAck:ack,stretchRoutines:[routine]});
  await a.savePrefs("safetyAck","stretchRoutines");
  await b.refreshDurable();

  fields(a,{"#stretchRows":{},"#stretchChoices":{},"input:invalid":null,"#stretchName":{value:"Edited"}});
  a.stretchActions.editStretch("r1");

  // Tab B deletes r1 while Tab A is editing it
  b.state.stretchRoutines = [];
  await b.savePrefs("stretchRoutines");

  await a.stretchActions.saveStretch();
  assert.equal(a.ui.toasts.at(-1),"This routine is no longer available.");
  assert.equal(a.ui.sheet.title,"Quick Routines");
  assert.deepEqual(a.state.stretchRoutines,[]);
});

// ISS-21: Error strings in backup, csv, db, store, lift-tools and shell are localized in zh-Hant
test("ISS-21 all core error strings have zh-Hant translations and translate in zh-Hant mode", () => {
  const {strings} = JSON.parse(read("web/data/locales/zh-Hant.json"));
  for (const name of ["core/backup","core/csv","core/db","core/store","shell"]) {
    for (const [,key] of read("web/src/"+name+".js").matchAll(/\bt\("([^"]+)"/g)) {
      assert.ok(strings[key], `Missing zh-Hant translation for ${name}: ${key}`);
    }
  }
  const requiredKeys = [
    "Backup data is empty","Invalid JSON backup","Unsupported backup format","Not a GoodStretch backup file",
    "Backup is missing workout records","Backup contains an invalid activity record","Backup contains an invalid lift set",
    "Backup contains invalid settings","Expected a load between 0 and 10000 kg",
    "CSV contains duplicate column headers","Database open timed out","Database blocked",
    "Storage transaction timed out","Storage transaction aborted"
  ];
  for (const key of requiredKeys) {
    assert.ok(strings[key] && /[\u4e00-\u9fff]/.test(strings[key]), `Expected zh-Hant text for: ${key}`);
  }

  // Verify runtime localization in zh-Hant client
  const zh = client({initial:{lang:"zh-Hant"}});
  assert.equal(zh.state.lang,"zh-Hant");
  zh.liftActions.openExercise("Back Squat");
  Object.assign(zh.draft(),{weight:"15000",reps:"5"});
  assert.throws(() => zh.liftActions.plates(),/請輸入 0–10000 公斤/);
  assert.throws(() => zh.liftActions.ramp(),/請輸入 0–10000 公斤/);
  // Also verify parseBackup / parseCsv localize directly when globalThis.GOODSTRETCH_LOCALES is active via client
  const prevWin = globalThis.window;
  try {
    globalThis.window = {GOODSTRETCH_LOCALES:{"zh-Hant":JSON.parse(read("web/data/locales/zh-Hant.json"))}};
    // Switch exported core state lang via zh client only affects bundled copy; check shell click translation:
    let threw = false;
    try { parseCsv('"unterminated'); } catch (e) { threw = true; assert.ok(strings[e.message]); }
    assert.ok(threw);
  } finally {
    if (prevWin === undefined) delete globalThis.window;
    else globalThis.window = prevWin;
  }
});

// ISS-22: Weights > 10000 kg rejected cleanly in strengthFields, plates, ramp, and CSV import
test("ISS-22 weights over 10000 kg are rejected in strengthFields, plates, ramp and parseImportCsv", () => {
  const app = client();
  app.liftActions.openExercise("Back Squat");
  assert.throws(() => app.strengthFields({weight:"10001",reps:"5"}),/Use 0–10000 kg/);
  assert.equal(app.strengthFields({weight:"10000",reps:"5"}).weightKg,10000);

  Object.assign(app.draft(),{weight:"15000",reps:"5"});
  assert.throws(() => app.liftActions.plates(),/Use 0–10000 kg/);
  assert.throws(() => app.liftActions.ramp(),/Use 0–10000 kg/);
  Object.assign(app.draft(),{weight:"-5",reps:"5"});
  assert.throws(() => app.liftActions.plates(),/Use 0–10000 kg/);

  const csv = "Date,Exercise,Weight (kgs),Reps\n2026-01-01,Squat,10001,5\n2026-01-01,Squat,10000,5";
  const res = parseImportCsv(csv);
  assert.equal(res.invalid,1);
  assert.equal(res.sets.length,1);
  assert.equal(res.sets[0].weightKg,10000);

  const lbsRes = parseImportCsv("Date,Exercise,Weight (lbs),Reps\n2026-01-01,Squat,25000,5");
  assert.equal(lbsRes.invalid,1);
  assert.equal(lbsRes.sets.length,0);
});

// ISS-23: Bright-mode --teal, --action, and --emerald achieve >= 4.5:1 WCAG AA contrast
test("ISS-23 Bright-mode --teal, --action and --emerald meet WCAG AA 4.5:1 contrast", () => {
  const css = read("web/styles.css");
  const rootBlock = css.match(/:root\s*\{([^}]+)\}/)[1];
  const token = name => {
    const m = rootBlock.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(m, `Missing hex token ${name}`);
    return m[1].toUpperCase();
  };
  const lum = hex => {
    const [r,g,b] = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16)/255)
      .map(c => c <= 0.03928 ? c/12.92 : ((c+0.055)/1.055)**2.4);
    return 0.2126*r + 0.7152*g + 0.0722*b;
  };
  const ratio = (a,b) => {
    const [l1,l2] = [lum(a),lum(b)].sort((x,y) => y-x);
    return (l1+0.05)/(l2+0.05);
  };
  const teal = token("--teal"), action = token("--action"), emerald = token("--emerald");
  const surface = token("--surface"), bg = token("--bg"), surface2 = token("--surface-2");
  assert.equal(teal,"#096E5B");
  assert.equal(action,"#076958");
  for (const bgColor of [surface,bg,surface2]) {
    assert.ok(ratio(teal,bgColor) >= 4.5, `--teal vs ${bgColor} = ${ratio(teal,bgColor).toFixed(2)}`);
    assert.ok(ratio(action,bgColor) >= 4.5, `--action vs ${bgColor} = ${ratio(action,bgColor).toFixed(2)}`);
    assert.ok(ratio(emerald,bgColor) >= 4.5, `--emerald vs ${bgColor} = ${ratio(emerald,bgColor).toFixed(2)}`);
  }
});

// R2-2: Offline recovery merges inside IDB write tx so concurrent tab saves survive
test("R2-2 offline recovery merges inside IDB write tx without overwriting concurrent tab routine", async () => {
  const storage = recoveryStorage();
  const baseIDB = memoryIDB({...migrateV2(),safetyAck:ack,routines:[]});
  await openTab({storage,indexedDB:baseIDB});

  // Offline tab creates an offline routine while IDB is unavailable
  const {app:offline} = await openTab({storage});
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date:localDay(),ts:100,redFlags:[]}}]);
  await offline.liftActions.addLift("Deadlift");
  fields(offline,{"#routineName":{value:"Offline Pull"}});
  await offline.liftActions.saveRoutine();

  // Wrap IDB so a concurrent tab commits a routine between recovery's initial read and write tx
  let injected = false;
  const racingIDB = {
    stores:baseIDB.stores,
    open(name,version) {
      const req = baseIDB.open(name,version);
      const origTx = req.result.transaction.bind(req.result);
      req.result.transaction = (names,mode) => {
        if (mode === "readwrite" && !injected) {
          injected = true;
          const kv = baseIDB.stores.get("kv").get("state");
          kv.value.routines = [...(kv.value.routines || []), {id:"conc-1",name:"Concurrent Push",names:["Flat Barbell Bench Press"]}];
        }
        return origTx(names,mode);
      };
      return req;
    }
  };

  const {app:recovered} = await openTab({storage,indexedDB:racingIDB});
  assert.equal(injected,true);
  assert.deepEqual(recovered.state.routines.map(r => r.name).sort(),["Concurrent Push","Offline Pull"]);

  // Second read from IDB must also contain both routines
  const {app:second} = await openTab({storage,indexedDB:baseIDB});
  assert.deepEqual(second.state.routines.map(r => r.name).sort(),["Concurrent Push","Offline Pull"]);
});

// R2-3: Timed-out IDB write whose abort() throws InvalidStateError waits for oncomplete
test("R2-3 IDB write timeout after writes issued resolves cleanly when abort() throws and oncomplete fires", async () => {
  const puts = [];
  let activeTx;
  const stores = new Map(["kv","sets","events"].map(n => [n,new Map()]));
  stores.get("kv").set("state",{id:"state",value:migrateV2()});
  const fakeIDB = {
    open() {
      const req = {
        result:{
          objectStoreNames:{contains:k => stores.has(k)},
          createObjectStore:k => stores.set(k,new Map()),
          deleteObjectStore:k => stores.delete(k),
          close(){},
          transaction(_names,mode) {
            const tx = {
              abortAttempts:0,
              abort() {
                this.abortAttempts++;
                throw Object.assign(Error("Transaction already committing"),{name:"InvalidStateError"});
              },
              objectStore(name) {
                const map = stores.get(name);
                return {
                  put:row => { puts.push([name,row]); map.set(row.id,row); },
                  clear:() => map.clear(),
                  getAll:() => ({result:[...map.values()]}),
                  get:id => {
                    const r = {result:map.get(id)};
                    queueMicrotask(() => r.onsuccess?.());
                    return r;
                  }
                };
              }
            };
            if (mode !== "readwrite") setImmediate(() => tx.oncomplete?.());
            else activeTx = tx;
            return tx;
          }
        },
        transaction:{objectStore:n => ({get:() => ({}),put(){}})}
      };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  };

  const origSetTimeout = globalThis.setTimeout;
  const app = client({indexedDB:fakeIDB,storage:recoveryStorage()});
  const db = await app.openDatabase();
  const s = await db.read();

  globalThis.setTimeout = (fn, ms, ...args) => origSetTimeout(fn, ms === 4000 ? 15 : ms, ...args);
  try {
    const pending = db.commit(s,{prefs:{theme:"dark"}});
    // Wait past the 15ms timeout so abort() is attempted and throws InvalidStateError
    await new Promise(resolve => origSetTimeout(resolve, 40));
    assert.equal(activeTx.abortAttempts,1);
    assert.ok(puts.length > 0);
    // Now commit finishes cleanly
    activeTx.oncomplete?.();
    await pending;
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
  assert.equal(stores.get("kv").get("state").value.theme,"dark");
});

// R2-5: Multipart CSV export groups identical set signatures so sequential import preserves all repeated sets
test("R2-5 multipart CSV export/import preserves repeated sets across split boundary and stays idempotent", () => {
  const enc = new TextEncoder();
  // Small low-maxBytes test with identical sets straddling the split boundary
  const repeated = {date,exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0,notes:"same-set-note".repeat(4)};
  const small = [
    {date,exercise:"Bench Press",category:"Chest",weightKg:80,reps:5,seconds:0,notes:"n1".repeat(20)},
    repeated,
    {date,exercise:"Deadlift",category:"Back",weightKg:140,reps:3,seconds:0,notes:"n2".repeat(20)},
    {...repeated},
    {date,exercise:"Overhead Press",category:"Shoulders",weightKg:50,reps:8,seconds:0,notes:"n3".repeat(20)},
    {...repeated}
  ];
  const smallParts = exportLiftCsvParts(small, 500);
  assert.ok(smallParts.length >= 2);
  const importedSmall = [];
  for (const part of smallParts) {
    assert.ok(enc.encode(part).length <= 500);
    const res = parseImportCsv(part,{existing:importedSmall});
    assert.equal(res.invalid,0);
    importedSmall.push(...res.sets);
  }
  assert.equal(importedSmall.length,small.length);
  for (const part of smallParts) {
    const again = parseImportCsv(part,{existing:importedSmall});
    assert.equal(again.sets.length,0);
  }

  // 5,500-set >5 MB export with identical repeated sets straddling the original 5 MB split boundary
  const bigNote = "a".repeat(1000);
  const sharedA = {date,exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0,notes:bigNote+"sharedA"};
  const sharedB = {date,exercise:"Bench Press",category:"Chest",weightKg:80,reps:5,seconds:0,notes:bigNote+"sharedB"};
  const large = Array.from({length:5500},(_,i) => {
    if (i === 0 || i === 4700 || i === 5499) return {...sharedA};
    if (i === 4750 || i === 4900 || i === 5100) return {...sharedB};
    return {date,exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0,notes:bigNote+i};
  });
  const parts = exportLiftCsvParts(large);
  assert.equal(parts.length,2);
  const imported = [];
  for (const p of parts) {
    assert.ok(enc.encode(p).length <= MAX_CSV_BYTES);
    const res = parseImportCsv(p,{existing:imported});
    assert.equal(res.invalid,0);
    imported.push(...res.sets);
  }
  assert.equal(imported.length,5500);
  // Re-importing Part 1 and Part 2 adds 0 duplicates
  for (const p of parts) {
    const reimport = parseImportCsv(p,{existing:imported});
    assert.equal(reimport.sets.length,0);
    assert.ok(reimport.duplicates > 0);
  }

  // Pathological single signature group larger than maxBytes splits cleanly without throwing or looping
  const identical = Array.from({length:10},() => ({...repeated}));
  const pathParts = exportLiftCsvParts(identical, 350);
  assert.ok(pathParts.length >= 2);
  for (const p of pathParts) assert.ok(enc.encode(p).length <= 350);
});

// R2-7: Caution completion survives reload / fresh tab without double-advancing currentDay
test("R2-7 caution completion persists across reload/second tab and Replay does not advance currentDay", async () => {
  const today = localDay();
  const storage = recoveryStorage();
  const indexedDB = memoryIDB({...migrateV2(),safetyAck:ack,currentDay:1});
  const {app:tab1} = await openTab({storage,indexedDB});
  await tab1.record([{id:"c1",k:"assess",src:"lb",ref:"c1",date:today,ts:today+"T08:00:00Z",
    meta:{id:"c1",date:today,ts:today+"T08:00:00Z",scale:5,backPain:0,morningStiffness:3,redFlags:[]}}]);
  const s1 = tab1.activeSession();
  assert.equal(s1.card.caution,true);
  assert.equal(s1.dayNum,1);
  for (let i = 0; i < s1.moves.length; i++) await tab1.todayActions.done();
  assert.equal(tab1.state.currentDay,2);

  // Open a fresh tab on the same DB (practice.completed is null)
  const {app:tab2} = await openTab({storage,indexedDB});
  const s2 = tab2.activeSession();
  assert.equal(s2.completedDay,1);
  assert.equal(s2.card?.caution,true);
  const html = tab2.todayView();
  assert.match(html,/Day 1 complete/);
  assert.match(html,/Review check-in/);
  assert.doesNotMatch(html,/data-action="sessions"/);

  // Replaying on the fresh tab must NOT advance currentDay to 3
  tab2.todayActions.replayDay();
  const replay = tab2.activeSession();
  assert.equal(replay.id,"lb-done");
  assert.equal(replay.dayNum,1);
  assert.equal(replay.card.replayDay,1);
  for (let i = 0; i < replay.moves.length; i++) await tab2.todayActions.done();
  assert.equal(tab2.state.currentDay,2);
  const {app:tab3} = await openTab({storage,indexedDB});
  assert.equal(tab3.state.currentDay,2);
});

// R2-8: Cross-store ID collision between events and sets is rejected in parseBackup
test("R2-8 parseBackup rejects cross-store ID collision between events and sets", () => {
  const payload = JSON.stringify({
    schema:BACKUP_SCHEMA,
    state:{
      events:[{id:"shared-id",k:"habit",date}],
      sets:[{id:"shared-id",exercise:"Back Squat",date,weightKg:100,reps:5}]
    }
  });
  assert.throws(() => parseBackup(payload, date), /duplicate record IDs/i);
});

// R2-9: Settings rejects weightStep > 1000 and backup.js rejects blank routine names & invalid/duplicate/forbidden routine IDs
test("R2-9 Settings caps weightStep at 1000 and parseBackup validates routine names and IDs", () => {
  const app = client({initial:{weightStep:2.5}});
  for (const bad of ["1001","2000","0","-5"]) {
    const target = {id:"weightStep",value:bad};
    app.changeSetting({target});
    assert.equal(app.state.weightStep,2.5);
    assert.equal(target.value,2.5);
    assert.equal(app.ui.toasts.at(-1),"Enter a positive increment up to 1000");
  }
  const okTarget = {id:"weightStep",value:"1000"};
  app.changeSetting({target:okTarget});
  assert.equal(app.state.weightStep,1000);
  const {strings} = JSON.parse(read("web/data/locales/zh-Hant.json"));
  assert.ok(strings["Enter a positive increment up to 1000"]);

  const make = routines => JSON.stringify({schema:BACKUP_SCHEMA,state:{events:[],sets:[],routines}});
  for (const bad of [
    [{id:"r1",name:"",names:["Back Squat"]}],
    [{id:"r1",name:"   ",names:["Back Squat"]}],
    [{id:"",name:"Push",names:["Back Squat"]}],
    [{id:"  ",name:"Push",names:["Back Squat"]}],
    [{id:123,name:"Push",names:["Back Squat"]}],
    [{id:"__proto__",name:"Push",names:["Back Squat"]}],
    [{id:"constructor",name:"Push",names:["Back Squat"]}],
    [{id:"prototype",name:"Push",names:["Back Squat"]}],
    [{id:"dup",name:"Push",names:["Back Squat"]},{id:"dup",name:"Pull",names:["Deadlift"]}]
  ]) {
    assert.throws(() => parseBackup(make(bad), date), /Invalid routines/i, JSON.stringify(bad));
  }
  const valid = parseBackup(make([
    {id:"r1",name:"Push",names:["Flat Barbell Bench Press"]},
    {name:"Legacy Pull",names:["Deadlift"]}
  ]), date);
  assert.equal(valid.state.routines.length,2);
});

// R2-10: Case-split custom exercises deduplicate cleanly on offline recovery and saveCustom
test("R2-10 case-split custom exercise merges cleanly on offline recovery without duplicates", async () => {
  const primaryCustom = {exercise:"Primary Curl",category:"Biceps",timed:false,rest:90,tags:[]};
  const storage = recoveryStorage();
  const indexedDB = memoryIDB({...migrateV2(),safetyAck:ack,custom:[primaryCustom]});
  await openTab({storage,indexedDB});

  const {app:offline} = await openTab({storage});
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date:localDay(),ts:100,redFlags:[]}}]);
  fields(offline,{
    "#customName":{value:"primary curl"},
    "#customRest":{value:"60"},
    "#customStep":{value:"1.25"},
    "#customCategory":{value:"Biceps"},
    "#customType":{value:"Strength"}
  });
  await offline.liftActions.saveCustom();

  for (let pass = 0; pass < 2; pass++) {
    const {app} = await openTab({storage,indexedDB});
    assert.equal(app.state.custom.length,1);
    assert.equal(app.state.custom[0].exercise.toLowerCase(),"primary curl");
    assert.equal(app.state.custom[0].rest,60);
  }
});

// R2-12: Body toast CSS uses data-action="bodyTab" across TRACK, HISTORY, and GRAPH tabs
test("R2-12 styles.css anchors body dialog toast via data-action=bodyTab", () => {
  const css = read("web/styles.css");
  assert.match(css,/dialog:has\(\[data-action="bodyTab"\]\) #toast/);
  assert.doesNotMatch(css,/dialog:has\(#bodyweight\) #toast/);
});

// R3 (A-5 + P2 order): 5,500 identical oversized sets and interleaved weights round-trip losslessly in exact order
test("A-5 multipart CSV preserves 5,500 identical 1000-char sets and exact chronological set order", () => {
  const enc = new TextEncoder();
  // Exact 5,500 identical sets with 1,000-char notes spanning two >5 MB parts
  const identicalRow = {date,exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0,notes:"n".repeat(1000)};
  const identicalAll = Array.from({length:5500}, () => ({...identicalRow}));
  const parts = exportLiftCsvParts(identicalAll);
  assert.equal(parts.length, 2);
  const imported = [];
  for (const part of parts) {
    assert.ok(enc.encode(part).length <= MAX_CSV_BYTES);
    const res = parseImportCsv(part, {existing:imported});
    assert.equal(res.invalid, 0);
    imported.push(...res.sets);
  }
  assert.equal(imported.length, 5500);
  assert.equal(imported[0].setOrder, 1);
  assert.equal(imported[5499].setOrder, 5500);
  // Idempotent re-import of every part
  for (const part of parts) {
    const again = parseImportCsv(part, {existing:imported});
    assert.equal(again.sets.length, 0);
    assert.ok(again.duplicates > 0);
  }

  // Chronological order 100, 90, 100 kg preserved across multipart split (setOrder 1, 2, 3)
  const ordered = [
    {date,exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0,notes:"x".repeat(120)},
    {date,exercise:"Back Squat",category:"Legs",weightKg:90,reps:5,seconds:0,notes:"x".repeat(120)},
    {date,exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0,notes:"x".repeat(120)}
  ];
  const orderParts = exportLiftCsvParts(ordered, 360);
  assert.ok(orderParts.length >= 2);
  const restored = [];
  for (const part of orderParts) {
    const res = parseImportCsv(part, {existing:restored});
    restored.push(...res.sets);
  }
  assert.deepEqual(restored.map(s => s.weightKg), [100, 90, 100]);
  assert.deepEqual(restored.map(s => s.setOrder), [1, 2, 3]);
});

// R3 (A-8): Pre-fix legacy dirty fallback retains its additions even after a new post-upgrade offline UI edit
test("A-8 legacy pre-fix dirty fallback additions survive a subsequent post-upgrade offline edit and recovery", async () => {
  const primaryCustom = {exercise:"Primary Press",category:"Shoulders",timed:false,rest:90,tags:[]};
  const primaryRoutine = {id:"r-prim",name:"Primary Split",names:["Back Squat"]};
  const legacyCustom = {exercise:"Legacy Curl",category:"Biceps",timed:false,rest:90,tags:[]};
  const legacyRoutine = {id:"r-leg",name:"Legacy Split",names:["Legacy Curl"]};
  const storage = recoveryStorage();
  const indexedDB = memoryIDB({...migrateV2(),safetyAck:ack,custom:[primaryCustom],routines:[primaryRoutine]});
  // Seed pre-fix dirty fallback snapshot (no customEdits/routineEdits metadata)
  const fallback = {...migrateV2(),safetyAck:ack,custom:[legacyCustom],routines:[legacyRoutine],fallbackDirty:true};
  storage.setItem("goodstretch_v4_fallback", JSON.stringify(fallback));

  // Stay offline after upgrade and save one more custom exercise and routine through the UI
  const {app:offline} = await openTab({storage});
  await offline.record([{...alertEvent,id:"clear",meta:{id:"clear",date:localDay(),ts:100,redFlags:[]}}]);
  fields(offline,{
    "#customName":{value:"New Offline Row"},
    "#customRest":{value:"75"},
    "#customStep":{value:"2.5"},
    "#customCategory":{value:"Back"},
    "#customType":{value:"Strength"}
  });
  await offline.liftActions.saveCustom();
  offline.state.liftQueue = {[offline.day]:["New Offline Row"]};
  await offline.saveRoutine("New Offline Split");

  // Recover with primary IDB across two reads: primary + legacy + new must all survive
  for (let pass = 0; pass < 2; pass++) {
    const {app} = await openTab({storage,indexedDB});
    const exNames = app.state.custom.map(x => x.exercise).sort();
    const rNames = app.state.routines.map(r => r.name).sort();
    assert.deepEqual(exNames, ["Legacy Curl", "New Offline Row", "Primary Press"]);
    assert.deepEqual(rNames, ["Legacy Split", "New Offline Split", "Primary Split"]);
    assert.equal(storage.getItem("goodstretch_v4_fallback"), null);
  }
});

// R3 (A-9): Malformed Body metric events cannot replace history or crash bodySheet()
test("A-9 malformed Body metric events are rejected before replacing history", async () => {
  const existing = {id:"keep1",date,ts:date+"T09:00:00Z",exercise:"Back Squat",category:"Legs",weightKg:100,reps:5,seconds:0};
  let commits = 0;
  const app = client({initial:{sets:[existing]},commit:async()=>{commits++;}});
  const badEvents = [
    {id:"m1",k:"metric",src:"body",ref:"bodyweight",date},
    {id:"m2",k:"metric",src:"body",ref:"bodyweight",date,meta:null},
    {id:"m3",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:"75",unit:"kg"}},
    {id:"m4",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:-5,unit:"kg"}},
    {id:"m5",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:75}},
    {id:"m6",k:"metric",src:"body",ref:"bodyfat",date,meta:{value:120,unit:"%"}}
  ];
  for (const ev of badEvents) {
    const raw = serializeBackup({...migrateV2(),events:[ev],sets:[]});
    assert.throws(() => parseBackup(raw, date), /invalid activity record/i, ev.id);
  }
  assert.equal(commits, 0);
  const valid = parseBackup(serializeBackup({...migrateV2(),events:[
    {id:"ok1",k:"metric",src:"body",ref:"bodyweight",date,meta:{value:75.5,unit:"kg"}},
    {id:"ok2",k:"metric",src:"body",ref:"bodyfat",date,meta:{value:18,unit:"%"}}
  ],sets:[]}), date);
  assert.equal(valid.counts.events, 2);

  // R4 (A-9 residual): Pre-existing malformed metric rows cannot crash Body (TRACK/HISTORY/GRAPH) or Analysis -> LIFTS
  const goodBw = {id:"bw1",k:"metric",src:"body",ref:"bodyweight",date,ts:date+"T08:00:00Z",meta:{value:75,unit:"kg"}};
  const badEarly = {id:"bad1",k:"metric",src:"body",ref:"bodyweight",date,ts:date+"T07:00:00Z"};
  const badLate = {id:"bad2",k:"metric",src:"body",ref:"bodyweight",date,ts:date+"T09:00:00Z",meta:null};
  for (const evs of [[badEarly,goodBw],[goodBw,badLate],[badLate]]) {
    const legacy = client({initial:{events:evs,sets:[existing]}});
    for (const tab of ["TRACK","HISTORY","GRAPH"]) {
      legacy.liftActions.bodyTab(tab);
      assert.doesNotThrow(()=>legacy.liftActions.body());
    }
    legacy.liftActions.analysis();
    assert.doesNotThrow(()=>legacy.liftActions.analysisTab("LIFTS"));
  }
});

// R4 (A-5 residual): Strong same-day sessions with repeated Set Order=1 survive 5 MiB multipart CSV export/import
test("A-5 R4 Strong same-day sessions resetting Set Order to 1 preserve all 4,998 rows across multipart split", () => {
  const enc = new TextEncoder();
  const note = "s".repeat(996);
  const strongRows = ["Date,Workout Name,Exercise Name,Set Order,Weight,Reps,Distance,Seconds,Notes,RPE"];
  // Morning session: Set Order 1 repeated across same day, padded to 4,997 rows + evening session resetting Set Order=1
  strongRows.push(`${date} 08:00:00,AM,Back Squat,1,100,5,0,0,${note},8`);
  for (let i = 2; i <= 4997; i++) {
    strongRows.push(`${date} 08:00:00,AM,Back Squat,${i},100,5,0,0,${note},8`);
  }
  // Identical evening session on same day restarting Set Order at 1
  strongRows.push(`${date} 19:00:00,PM,Back Squat,1,100,5,0,0,${note},8`);
  const parsedStrong = parseImportCsv(strongRows.join("\n"));
  assert.equal(parsedStrong.format, "Strong");
  assert.equal(parsedStrong.sets.length, 4998);
  assert.equal(parsedStrong.sets[0].setOrder, 1);
  assert.equal(parsedStrong.sets[4997].setOrder, 1);

  const parts = exportLiftCsvParts(parsedStrong.sets);
  assert.equal(parts.length, 2);
  const restored = [];
  for (const part of parts) {
    assert.ok(enc.encode(part).length <= MAX_CSV_BYTES);
    const res = parseImportCsv(part, {existing:restored});
    assert.equal(res.invalid, 0);
    restored.push(...res.sets);
  }
  assert.equal(restored.length, 4998);
  assert.equal(restored[0].setOrder, 1);
  assert.equal(restored[4997].setOrder, 4998);
  for (const part of parts) {
    const again = parseImportCsv(part, {existing:restored});
    assert.equal(again.sets.length, 0);
    assert.ok(again.duplicates > 0);
  }
});
