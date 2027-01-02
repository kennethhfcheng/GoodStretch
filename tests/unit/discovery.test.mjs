import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { read } from "./_fixtures.mjs";
import { alertEvent, client, date } from "./_harness.mjs";

test("ISS-08, ISS-17 and ISS-18 consume only recognized deep links, query first per key",()=>{
  let replacement;
  const history = {state:{entry:2},replaceState(...args){replacement=args;}};
  const win = {history,addEventListener(){},scrollTo(){}};
  const href = "https://example.org/app/?source=ad&tab=lift#?tab=moves&move=E02&lang=zh&routine=desk&keep=3";
  const app = client({win,href});
  for (const key of ["lang","tab","routine"]) for (const value of ["constructor","__proto__","prototype"])
    assert.equal(app.parseDeepLink("?"+key+"="+value),null);
  assert.deepEqual(app.prepareDeepLink(),{lang:"zh-Hant",routine:"posture",move:"E02",tab:"Lift"});
  assert.deepEqual(replacement,[history.state,"","https://example.org/app/?source=ad#keep=3"]);
  const cleaned = new URL(replacement[2]);
  assert.equal(app.parseDeepLink(cleaned.search,cleaned.hash),null);
  history.replaceState = ()=>{throw Error("unavailable");};
  assert.equal(app.prepareDeepLink().move,"E02");
});

test("Language deep links keep shared routine tokens pending for the import flow",()=>{
  const token = Buffer.from(JSON.stringify({schema:"goodstretch.routine.v1",name:"Desk",moves:[{id:"E01"}]})).toString("base64url");
  const href = "https://example.org/app/?lang=zh#routine="+token;
  let cleaned;
  const win = {history:{replaceState(_,title,url){cleaned=new URL(url);}},addEventListener(){},scrollTo(){}};
  const app = client({win,href,initial:{safetyAck:null}});
  assert.equal(app.prepareDeepLink().lang,"zh-Hant");
  assert.equal(cleaned.search,"");
  assert.equal(cleaned.hash,"#routine="+token);
  assert.equal(app.applyPendingDeepLink(),false);
});

test("ISS-13 only shell navigations with queries use network first and the offline shell",async()=>{
  const scope = "https://example.org/app/", handlers = {}, calls = [];
  const stylesheet = read("dist/index.html").match(/href="(styles\.css\?v=[a-f0-9]+)"/)[1];
  let online = false;
  vm.runInNewContext(read("dist/sw.js"),{URL,Response,
    self:{registration:{scope},location:new URL(scope),addEventListener:(name,fn)=>handlers[name]=fn},
    caches:{open:async()=>({match:async key=>key==="./index.html" ? "cached" : key.url===scope+stylesheet ? "styles" : null})},
    fetch:async request=>{
      calls.push(request.url);
      if (!online) throw Error("offline");
      return {status:200,type:"basic",source:"network"};
    }
  });
  function navigate(path,mode="navigate") {
    let result;
    handlers.fetch({request:{method:"GET",url:scope+path,mode},respondWith:p=>result=p});
    return result;
  }
  for (const path of ["?routine=unwind","index.html?move=E02"]) {
    assert.equal(await navigate(path),"cached");
    assert.equal(calls.at(-1),scope+path);
  }
  assert.equal(await navigate(stylesheet,"cors"),"styles");
  assert.equal(navigate("styles.css?v=stale","cors"),undefined);
  online = true;
  assert.equal((await navigate("?tab=lift")).source,"network");
  assert.equal(navigate("lower-back-hip-unwind/?src=app"),undefined);
  assert.equal(navigate("?tab=lift","cors"),undefined);
});

test("parseDeepLink normalizes valid routines, aliases, moves, tabs and languages while rejecting invalid input", () => {
  const app = client();
  assert.deepEqual(app.parseDeepLink("?routine=unwind&lang=zh-Hant"), {
    lang: "zh-Hant", routine: "unwind", move: null, tab: null
  });
  assert.deepEqual(app.parseDeepLink("?routine=lower-back&lang=zh-hk"), {
    lang: "zh-Hant", routine: "unwind", move: null, tab: null
  });
  assert.deepEqual(app.parseDeepLink("?routine=back-pain"), {
    lang: null, routine: "unwind", move: null, tab: null
  });
  assert.deepEqual(app.parseDeepLink("?routine=desk-shoulder-reset"), {
    lang: null, routine: "posture", move: null, tab: null
  });
  assert.deepEqual(app.parseDeepLink("?routine=daily"), {
    lang: null, routine: "lb", move: null, tab: null
  });
  assert.deepEqual(app.parseDeepLink("?move=e01"), {
    lang: null, routine: null, move: "E01", tab: null
  });
  assert.deepEqual(app.parseDeepLink("", "#routine=gentle&tab=progress"), {
    lang: null, routine: "gentle", move: null, tab: "Progress"
  });
  assert.equal(app.parseDeepLink("?routine=ski&move=<script>&tab=admin&lang=fr"), null);
  assert.equal(app.parseDeepLink(""), null);
});

test("deep links route returning users directly to routines and moves", () => {
  const app = client();
  app.prepareDeepLink("?routine=unwind");
  assert.equal(app.applyPendingDeepLink(), true);
  assert.equal(app.navigation.page, "Today");
  assert.equal(app.activeSession().id, "unwind");
  // Consumed once so subsequent calls are a no-op
  assert.equal(app.applyPendingDeepLink(), false);

  app.prepareDeepLink("?move=E01");
  assert.equal(app.applyPendingDeepLink(), true);
  assert.equal(app.navigation.page, "Moves");
  assert.equal(app.ui.sheet.title, "Wall Breathing");
});

test("deep links never bypass initial safety onboarding, tracking-only mode, red flags or stiffness limits", async () => {
  // 1. Pre-onboarding: lang applies, routine stays pending until safety is accepted
  const fresh = client({ initial: { safetyAck: null } });
  fresh.prepareDeepLink("?lang=zh-Hant&routine=unwind");
  assert.equal(fresh.state.lang, "zh-Hant");
  assert.equal(fresh.applyPendingDeepLink(), false);

  // Accepting full safety mode applies the pending routine
  fresh.document.checked = true;
  await fresh.settingsActions.setMode("full");
  assert.equal(fresh.navigation.page, "Today");
  assert.equal(fresh.activeSession().id, "unwind");

  // 2. Choosing tracking_only drops guided routine intent
  const tracking = client({ initial: { safetyAck: null } });
  tracking.prepareDeepLink("?routine=unwind");
  await tracking.settingsActions.setMode("tracking_only");
  assert.equal(tracking.state.safetyAck.mode, "tracking_only");
  assert.equal(tracking.activeSession().id, "tracking");

  // 3. Active red flag blocks routine and move deep links
  const flagged = client({ initial: { events: [alertEvent] } });
  flagged.prepareDeepLink("?routine=unwind");
  assert.equal(flagged.applyPendingDeepLink(), false);
  assert.equal(flagged.activeSession().id, "safety");

  flagged.prepareDeepLink("?move=E01");
  assert.equal(flagged.applyPendingDeepLink(), false);
  assert.equal(flagged.ui.sheet, undefined);

  // 4. Stiffness 3/5 caution limit blocks quick-routine override
  const stiff = client({
    initial: {
      events: [{ id: "stiff", k: "assess", ref: "a", date, meta: { id: "a", date, scale: 5, backPain: 0, morningStiffness: 3 } }]
    }
  });
  stiff.live.today = { ...stiff.live.today, date };
  // Re-evaluate against today's date by using local today
  const todayStr = stiff.context().date;
  stiff.state.events = [{ id: "stiff", k: "assess", ref: "a", date: todayStr, meta: { id: "a", date: todayStr, scale: 5, backPain: 0, morningStiffness: 3 } }];
  stiff.refreshRecords();
  stiff.prepareDeepLink("?routine=unwind");
  assert.equal(stiff.applyPendingDeepLink(), false);
  assert.notEqual(stiff.practice.selection, "unwind");
});

test("service worker passes through static discovery routes without returning 404", async () => {
  const scope = "https://example.org/GoodStretch/";
  const handlers = {};
  vm.runInNewContext(read("dist/sw.js"), {
    URL,
    Response,
    self: {
      registration: { scope },
      location: new URL(scope),
      addEventListener: (event, fn) => { handlers[event] = fn; }
    },
    caches: { open: async () => ({ match: async () => null, put: async () => {} }) },
    fetch: async () => new Response("ok", { status: 200 })
  });

  for (const path of ["robots.txt", "sitemap.xml", "llms.txt", "llms-full.txt", "catalog.json", "lower-back-hip-unwind/", "desk-shoulder-reset/", "moves/", "zh-hant/"]) {
    let intercepted = false;
    handlers.fetch({
      request: new Request(scope + path),
      respondWith: () => { intercepted = true; }
    });
    assert.equal(intercepted, false, `Expected SW pass-through for ${path}`);
  }

  let unknownResponse;
  handlers.fetch({
    request: new Request(scope + "nonexistent-secret.txt"),
    respondWith: p => { unknownResponse = p; }
  });
  assert.equal((await unknownResponse).status, 404);
});

test("generated discovery files expose structured metadata and honest non-medical safety framing", () => {
  const catalog = JSON.parse(read("dist/catalog.json"));
  assert.equal(catalog.schema, "goodstretch.catalog.v1");
  assert.equal(catalog.safetyPolicy.medicalDevice, false);
  assert.equal(catalog.quickRoutines.length, 5);
  assert.equal(catalog.moves.length, 22);
  assert.ok(catalog.quickRoutines.some(r => r.id === "unwind" && r.launchUrl.endsWith("/?routine=unwind")));

  const llms = read("dist/llms.txt");
  assert.match(llms, /Not a medical device/);
  assert.match(llms, /\?routine=unwind/);
  assert.match(llms, /lower-back-hip-unwind\//);

  const html = read("dist/lower-back-hip-unwind/index.html");
  assert.match(html, /Lower-Back &amp; Hip Unwind/);
  assert.match(html, /href="\.\.\/\?routine=unwind"/);
  assert.match(html, /application\/ld\+json/);
});
