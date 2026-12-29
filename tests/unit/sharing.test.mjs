import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { client, date } from "./_harness.mjs";

test("Android Back leaves local documents before app navigation and queues multiple pending shares in arrival order", () => {
  const source = readFileSync(new URL("../../android/app/src/main/java/app/goodstretch/MainActivity.kt", import.meta.url),"utf8");
  const back = source.split("private fun handleBackNavigation()")[1].split("override fun onBackPressed")[0];
  assert.match(back.split("webView.evaluateJavascript")[0], /if \(webView.url != START_URL\) \{\s*if \(webView.canGoBack\(\)\) webView.goBack\(\) else webView.loadUrl\(START_URL\)\s*return/);
  assert.match(source, /private val pendingShares = ArrayDeque<PendingShare>\(\)/);
  assert.match(source, /private var pageGeneration = 0L/);
  assert.match(source, /pageGeneration\+\+/);
  assert.equal((source.match(/pendingShares\.addLast\(/g) || []).length, 2);
  const delivery = source.split("private fun deliverPendingSharedText()")[1].split("@Deprecated")[0];
  assert.match(delivery, /if \(deliveringSharedText\) return[\s\S]*val head = pendingShares\.firstOrNull\(\) \?: return[\s\S]*if \(!head\.ready\) return[\s\S]*webView\.url != START_URL\) return[\s\S]*val gen = pageGeneration[\s\S]*if \(gen != pageGeneration\) return@evaluateJavascript[\s\S]*delivered == "true" && pendingShares\.firstOrNull\(\) === head[\s\S]*pendingShares\.removeFirst\(\)[\s\S]*deliverPendingSharedText\(\)/);
  assert.equal((delivery.match(/pendingShares\.removeFirst\(\)/g) || []).length, 2);
});

test("JS share receiver queues multiple shares during boot and active previews so each remains individually actionable", async () => {
  const csv1 = `Date,Exercise,Category,Weight (kgs),Reps\n${date},Bench Press,Chest,80,5\n`;
  const csv2 = `Date,Exercise,Category,Weight (kgs),Reps\n${date},Back Squat,Legs,100,5\n`;
  for (const duringBoot of [true, false]) {
    const dlg = {
      open: false, innerHTML: "", scrollTop: 0,
      classList: {remove(){}, add(){}}, style: {},
      showModal(){ this.open = true; },
      close(){ this.open = false; },
      querySelector(){ return null; }, querySelectorAll(){ return []; },
      addEventListener(){}
    };
    const toastEl = {};
    const doc = {
      hidden: true, activeElement: {matches: () => true},
      body: {append(){}, classList: {toggle(){}}},
      style: {setProperty(){}},
      addEventListener(){}, querySelectorAll(){ return []; },
      querySelector(s){
        if (s === "dialog") return dlg;
        if (s === "#toast") return toastEl;
        if (s === "#timer" || s === "main .stageWrap") return null;
        return this;
      }
    };
    const win = {addEventListener(){}, scrollTo(){}, matchMedia: () => ({matches:true, addEventListener(){}})};
    const committed = [];
    const app = client({doc,win,realSheets:true,deferLive:true,
      commit:async (next,ch) => committed.push(structuredClone({next,ch}))});
    if (!duringBoot) app.initLive();
    app.receiveShare(csv1);
    app.receiveShare(csv2);
    if (duringBoot) {
      assert.equal(dlg.open, false);
      app.initLive();
    }
    assert.equal(dlg.open, true);
    assert.match(dlg.innerHTML, /FitNotes preview/);
    assert.match(dlg.innerHTML, /1 set/);
    await app.commitImport();
    assert.equal(app.state.sets.length, 1);
    assert.equal(app.state.sets[0].exercise, "Bench Press");
    assert.equal(dlg.open, true, "second queued CSV should open immediately after first completes");
    assert.match(dlg.innerHTML, /FitNotes preview/);
    await app.commitImport();
    assert.equal(app.state.sets.length, 2);
    assert.deepEqual(app.state.sets.map(s => s.exercise).sort(), ["Back Squat", "Bench Press"]);
    assert.equal(dlg.open, false, "dialog closes cleanly once all queued shares are resolved");
    // Also verify dismissing the first preview opens the next queued share without dropping it.
    app.receiveShare(csv1);
    app.receiveShare(csv2);
    assert.equal(dlg.open, true);
    assert.match(dlg.innerHTML, /FitNotes preview/);
    app.closeSheet();
    assert.equal(dlg.open, true);
    assert.match(dlg.innerHTML, /FitNotes preview/);
    app.closeSheet();
    assert.equal(dlg.open, false);
  }
});

test("Deferred CSV commits never close or discard a subsequently opened queued share", async () => {
  const csv1 = `Date,Exercise,Category,Weight (kgs),Reps\n${date},Bench Press,Chest,80,5\n`;
  const csv2 = `Date,Exercise,Category,Weight (kgs),Reps\n${date},Back Squat,Legs,100,5\n`;
  {
    const dlg = {
      open: false, innerHTML: "", scrollTop: 0,
      classList: {remove(){}, add(){}}, style: {},
      showModal(){ this.open = true; },
      close(){ this.open = false; },
      querySelector(){ return null; }, querySelectorAll(){ return []; },
      addEventListener(){}
    };
    const toastEl = {};
    const doc = {
      hidden: true, activeElement: {matches: () => true},
      body: {append(){}, classList: {toggle(){}}},
      style: {setProperty(){}},
      addEventListener(){}, querySelectorAll(){ return []; },
      querySelector(s){
        if (s === "dialog") return dlg;
        if (s === "#toast") return toastEl;
        if (s === "#timer" || s === "main .stageWrap") return null;
        return this;
      }
    };
    const win = {addEventListener(){}, scrollTo(){}, matchMedia: () => ({matches:true, addEventListener(){}})};
    let releaseCommit = null;
    const app = client({doc,win,realSheets:true,
      commit:() => new Promise(res => { releaseCommit = res; })});
    app.receiveShare(csv1);
    app.receiveShare(csv2);
    const firstOp = app.commitImport();
    while (!releaseCommit) await Promise.resolve();
    // Double-tap while commit is in flight must be ignored cleanly.
    const dupOp = app.commitImport();
    // Dismiss Share 1 while its DB write is still pending -> Share 2 opens immediately.
    app.closeSheet();
    assert.equal(dlg.open, true);
    assert.match(dlg.innerHTML, /FitNotes preview/);
    // Release Share 1's DB write -> Share 2 MUST stay open and actionable!
    const r1 = releaseCommit; releaseCommit = null; r1();
    await Promise.all([firstOp, dupOp]);
    assert.equal(dlg.open, true, `deferred CSV completion must not close Share 2`);
    assert.match(dlg.innerHTML, /FitNotes preview/);
    const secondOp = app.commitImport();
    while (!releaseCommit) await Promise.resolve();
    const r2 = releaseCommit; releaseCommit = null; r2();
    await secondOp;
    assert.equal(dlg.open, false);
    assert.deepEqual(app.state.sets.map(s => s.exercise).sort(), ["Back Squat", "Bench Press"]);
  }
});
