// Uses an isolated file: origin with Playwright Chromium or installed Chrome.
const {chromium} = require("playwright-core");
const assert = require("node:assert/strict");
const {pathToFileURL} = require("node:url");
const {resolve} = require("node:path");
async function acknowledge(page) {
  const button=page.getByRole("button",{name:"Start stretching",exact:true});
  await button.waitFor();
  assert.ok(await button.isDisabled());
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(()=>window.__goodstretchHandleBack()),true);
  assert.ok(await button.isVisible());
  assert.equal(await page.locator(".player").count(),0);
  await page.check("#understandSafety");
  await button.click();
  await page.waitForSelector(".holdRing");
}
async function walk(browser,width,height,colorScheme) {
  const page = await browser.newPage({viewport:{width,height},hasTouch:true,colorScheme});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("console",msg=>{if(msg.type()==="error") errors.push(msg.text());});
  page.on("pageerror",err => errors.push(err.message));
  const el = (action,value) => page.locator(`[data-action="${action}"]`+(value==null?"":`[data-value="${value}"]`)+":visible").first();
  const click = (a,v) => el(a,v).click();
  const historyRows = () => page.evaluate(async()=>{
    const result=req=>new Promise(resolve=>{req.onsuccess=()=>resolve(req.result);});
    const db=await result(indexedDB.open("goodstretch_v4"));
    const tx=db.transaction(["sets","events"]);
    const [sets,events]=await Promise.all(["sets","events"].map(k=>result(tx.objectStore(k).getAll())));
    db.close();
    return {sets,events};
  });
  const field = key => page.locator(`[data-lift="${key}"]`);
  const back = () => page.evaluate(()=>window.__goodstretchHandleBack());
  const check = async name => {
    assert.deepEqual(errors,[]);
    const overflow = await page.evaluate(() => {
      return Math.max(...[document.documentElement,...document.querySelectorAll("dialog[open],main")].map(root=>root.scrollWidth-root.clientWidth));
    });
    assert.ok(overflow===0,name+" horizontal overflow "+overflow);
    if (process.env.LIFT_SCREEN_DIR) await page.screenshot({path:resolve(process.env.LIFT_SCREEN_DIR,`${width}-${colorScheme}-${name}.png`)});
  };
  try {
    await page.goto(pathToFileURL(resolve(__dirname,"../../dist/index.html")).href);
    await acknowledge(page);
    assert.equal(await page.locator("html").getAttribute("data-theme"),colorScheme);
    assert.ok(await page.locator(".holdRing").evaluate(el=>getComputedStyle(el).borderRadius==="50%" &&
      getComputedStyle(el).color===getComputedStyle(document.body).color));
    if (width<=800) {
      const tab=page.locator("#tabs [aria-current]");
      await tab.hover();
      assert.equal(await tab.evaluate(el=>getComputedStyle(el).backgroundColor),"rgba(0, 0, 0, 0)");
    }
    await check("today");
    await click("nav","Settings");
    assert.equal(await page.locator("#skiDate,#skiPhase").count(),0);
    assert.equal(await page.isChecked("#racketPack"),false);
    await page.focus("#skiPack");
    await page.keyboard.press("Space");
    await page.fill("#skiDate","2027-02-15");
    await page.check("#racketPack");
    await check("sport-packs");
    await click("nav","Today");
    await click("sessions");
    assert.equal(await page.locator('dialog [data-value="ski"],dialog [data-value="tennis"]').count(),2);
    await click("close");
    await click("nav","Settings");
    await page.uncheck("#skiPack");
    await page.uncheck("#racketPack");
    assert.equal(await page.locator("#skiDate,#skiPhase").count(),0);
    await click("nav","Today");
    await page.reload();
    await page.waitForSelector(".holdRing");
    for (const [id,first] of Object.entries({morning:"E04",posture:"U04",unwind:"E02",squat:"S06",bench:"U01",lb:"E02"})) {
      await click("sessions");
      assert.equal(await page.locator('dialog [data-value="ski"],dialog [data-value="tennis"]').count(),0);
      if (id==="morning") await check("quick-routines");
      await page.locator('dialog [data-action="choose"][data-value="'+id+'"]').click();
      await page.waitForSelector('.stageWrap[data-code="'+first+'"]');
    }
    await click("timer");
    await page.waitForSelector(".breathPill:has-text('Inhale')");
    await check("hold");
    await click("extend");
    await click("jump","1");
    assert.match(await page.locator("#timer").getAttribute("aria-label"),/^Hold/);
    const segments = await page.locator(".segments button").count();
    for (let i=0;i<segments;i++) {
      await click("done");
      await page.waitForFunction(n=>document.querySelectorAll(".segments .checked").length===n || document.querySelector(".celebrateCard"),i+1);
    }
    await page.waitForSelector(".celebrateCard");
    await check("complete");
    await click("nav","Moves");
    await check("moves");
    await click("detail");
    await check("detail"); await back();
    await click("nav","Lift");
    await check("empty");
    const cdp = await page.context().newCDPSession(page);
    const log = await page.locator("#dayLog").boundingBox();
    for (const [type,x] of [["touchStart",log.x+65],["touchMove",log.x+170],["touchEnd",null]]) {
      await cdp.send("Input.dispatchTouchEvent",{type,touchPoints:x ? [{x,y:410}] : []});
    }
    await page.waitForSelector(".dateJump:text('YESTERDAY')");
    await cdp.detach();
    await click("picker");
    await click("category","Chest");
    await check("picker");
    await click("addLift","Flat Barbell Bench Press");
    const inc = el("step","weight:1");
    const original = await field("weight").elementHandle();
    await inc.hover(); await page.mouse.down();
    await page.waitForFunction(()=>Number(document.querySelector('[data-lift="weight"]').value)>=5);
    await page.mouse.up();
    assert.ok(await original.evaluate(e=>e.isConnected));
    await field("weight").fill("50");
    await field("reps").fill("5");
    await field("notes").fill("Clean");
    await click("plates"); await check("plates"); await back();
    await click("ramp"); await check("ramp"); await back();
    await click("commitSet");
    await page.waitForSelector(".editable");
    assert.equal(await page.locator("#rest button").count(),0);
    await check("track");
    await click("step","weight:1");
    await click("commitSet");
    await page.waitForSelector(".editable .cup");
    assert.equal(await field("weight").inputValue(),"52.5");
    await click("editSet");
    await field("reps").fill("6");
    await click("commitSet");
    await page.waitForSelector(".editable[aria-pressed=true]",{state:"hidden"});
    assert.match(await page.locator(".editable").first().textContent(),/6 reps/);
    await click("liftTab","HISTORY");
    await check("history");
    await click("liftTab","GRAPH");
    await click("range","1m");
    await click("point");
    await check("graph");
    await click("records"); await check("records");
    assert.equal(await page.locator(".pctChip").count(),4);
    await click("fillWeight");
    assert.ok(Number(await field("weight").inputValue())>0);
    await click("lastSet");
    assert.ok(await back());
    await check("day");
    assert.equal(await page.locator(".cardOpen .deltaPill").first().evaluate(el=>getComputedStyle(el).marginLeft),"0px");
    await click("calendar");
    await check("calendar");
    await click("goDay");
    await click("calendar"); await click("liftDay","0");
    await click("liftMenu");
    await click("copyWorkout");
    await click("copySelected");
    await page.waitForSelector(".liftCard");
    await click("openExercise");
    await click("commitSet");
    await page.waitForSelector("#rest button");
    assert.equal(await page.locator("main").evaluate(el=>getComputedStyle(el).overflowY),"visible");
    await check("timer");
    await click("adjust","30"); await click("adjust","-30");
    await click("summary"); await check("summary"); await back();
    await back();
    await click("adjust","0");
    await click("picker");
    await page.locator(".liftSearch").fill("rowi");
    await click("addLift","Rowing / Erg");
    await field("distance").fill("2000");
    await click("commitSet");
    await page.waitForSelector(".editable");
    await field("time").fill("08:00");
    await field("calories").fill("88");
    assert.equal(await page.locator("#pace").textContent(),"2:00/500m");
    await check("cardio");
    await click("commitSet");
    await page.waitForSelector(".editable:nth-of-type(2)");
    await click("liftTab","GRAPH");
    await page.selectOption("#chartMetric",{label:"Calories"});
    await click("point");
    await back();
    await click("analysis");
    await page.selectOption("#analysisFilter",{label:"Chest"});
    await click("analysisRange","3m");
    await click("point");
    await check("analysis");
    await back();
    await click("body");
    for (const w of ["74","72.6"]) {
      await page.fill("#bodyweight",w);
      await page.fill("#bodyfat","15.4");
      await click("saveBody");
      await page.waitForFunction(()=>document.querySelector("#bodyweight")?.value==="");
    }
    assert.match(await page.locator("dialog").textContent(),/-1.4/);
    await check("body");
    await click("bodyTab","HISTORY");
    await check("bodyHistory");
    await click("bodyTab","GRAPH");
    await click("bodyRange","6m");
    const svg = page.locator("dialog .scrubSvg"), bounds = await svg.boundingBox();
    const scrubSample = async fraction => {
      await page.mouse.move(bounds.x+fraction*bounds.width,bounds.y+bounds.height*.5);
      return page.locator("dialog output").innerText();
    };
    await scrubSample(.2); await page.mouse.down();
    assert.match(await scrubSample(.21),/74 kg/);
    assert.match(await scrubSample(.95),/72.6 kg/);
    await page.mouse.up();
    await check("bodyGraph");
    for (const tab of ["HISTORY","GRAPH"]) {
      await click("bodyTab","TRACK");
      await page.fill("#bodyweight","78.9");
      await click("saveBody");
      await page.waitForFunction(()=>document.querySelector("#bodyweight")?.value==="");
      await click("bodyTab",tab);
      const rows = tab==="HISTORY" ? "dialog .metricRow" : "dialog .scrubSvg [data-action=point]";
      const count = tab==="HISTORY" ? 4 : 2;
      assert.equal(await page.locator(rows).count(),count+1);
      await page.locator('dialog #toast [data-action="undo"]').click();
      await page.waitForFunction(([rows,count])=>document.querySelectorAll(rows).length===count,[rows,count]);
    }
    await back();
    const history = await historyRows();
    const deleted = new Set(history.events.filter(e=>e.k==="delete").map(e=>e.ref));
    const metrics = history.events.filter(e=>e.k==="metric");
    assert.equal(metrics.length,6);
    assert.equal(metrics.filter(e=>!deleted.has(e.id)).length,4);
    assert.ok(history.sets.some(s=>s.calories===88));
    assert.equal(await back(),true);
    assert.equal(await back(),false);
    await page.reload();
    await click("nav","Lift");
    assert.equal(await page.locator(".liftCard").count(),2);
    await check("reloaded");
    await click("routines");
    await page.fill("#routineName","Upper body");
    await click("saveRoutine");
    await page.waitForSelector("dialog button:has-text('Upper body')");
    await back();
    await click("liftDay","1");
    await click("routines");
    await click("template","2");
    await page.waitForSelector(".liftCard");
    assert.equal(await page.locator(".liftCard").count(),2);
    await click("nav","Settings");
    await check("settings");
    assert.equal(await page.locator('input[type="file"]').count(),0);
    await page.selectOption("#weightUnit",{label:"lbs"});
    await page.fill("#weightStep","5");
    await page.locator("#weightStep").blur();
    await click("nav","Lift");
    await click("picker");
    await click("custom");
    await page.fill("#customName","Cable curl");
    await page.selectOption("#customCategory",{label:"Biceps"});
    await page.fill("#customStep","1.25");
    await click("saveCustom");
    await click("step","weight:1");
    assert.equal(await field("weight").inputValue(),"1.25");
    await field("weight").fill("100");
    await field("reps").fill("12");
    await click("warmup");
    await click("commitSet");
    await page.waitForSelector(".editable");
    assert.match(await page.locator(".editable").innerText(),/Warmup/);
    await click("editSet");
    await click("deleteSet");
    await page.waitForSelector(".editable",{state:"hidden"});
    await click("exerciseMenu");
    await click("removeExercise");
    await page.waitForSelector("#dayLog");
    assert.equal(await page.locator(".liftCard").count(),2);
    await click("calendar"); await click("liftDay","0");
    await click("openExercise","Flat Barbell Bench Press");
    assert.match(await page.locator(".stepper").first().innerText(),/lbs/);
    await click("commitSet");
    await page.waitForSelector(".editable:nth-of-type(4)");
    await back();
    assert.ok((await historyRows()).sets.some(s=>s.weightKg===52.5));
    await click("liftDay","-1");
    await click("openExercise","Flat Barbell Bench Press");
    await field("weight").fill("77.5");
    await page.clock.setFixedTime(new Date(Date.now()+86400000));
    await page.waitForSelector(".exerciseTop small:not(:has-text('YESTERDAY'))");
    assert.equal(await field("weight").inputValue(),"77.5");
    await back();
    await click("openExercise","Flat Barbell Bench Press");
    assert.equal(await field("weight").inputValue(),"77.5");
    await back();
    await click("nav","Progress");
    assert.equal(await page.locator(".heat").count(),1);
    await check("progress");
    await click("habit"); await page.waitForSelector('[aria-pressed="true"] .habitCheck');
    assert.equal(await el("trigger","flexion").count(),0);
    await page.getByText("Optional mobility benchmarks",{exact:true}).click();
    await check("benchmarks");
    await click("trigger","flexion");
    assert.equal(await page.inputValue('[name="trigger"]'),"flexion");
    await page.check('[name="backPain"][value="0"]');
    await page.check('[name="morningStiffness"][value="0"]');
    await page.check('[name="flag"][value="weakness"]');
    await page.click("#checkIn button.primary");
    await page.waitForSelector(".alert");
    await click("nav","Lift");
    assert.equal(await page.locator("#dayLog").count(),0);
    assert.match(await page.locator("main").innerText(),/Safety alert/);
    await check("safety");
    await page.locator('nav:visible [data-value="Progress"]').click();
    assert.equal(await page.locator(".bentoGrid > details > #checkIn").count(),1);
    assert.equal(await page.locator('[data-action="habit"]').count(),0);
    await click("nav","Moves");
    assert.match(await page.locator("main").innerText(),/emergency medical care/);
    assert.deepEqual(errors,[]);
    console.log(`PASS ${width}x${height} ${colorScheme} Lift, calendar, edit, copy, rest, history, graphs, cardio, analysis, body, persistence, Back, reload, midnight, custom routines, lbs, swipe and safety`);
  } catch (error) {
    console.error(errors,await page.locator("body").innerText().then(s=>s.slice(0,900)));
    throw error;
  } finally { await page.close(); }
}
// Exercise the AndroidX JSON boundary and real IndexedDB transactions in two WebViews.
async function nativeRoundTrip(browser) {
  const ctx = await browser.newContext({viewport:{width:390,height:844},colorScheme:"dark"});
  ctx.setDefaultTimeout(5000);
  const errors = [];
  ctx.on("page",p=>{
    p.on("pageerror",e=>errors.push(e.message));
    p.on("console",m=>{ if (m.type()==="error") errors.push(m.text()); });
  });
  await ctx.addInitScript(()=>{
    window.calls=[];
    window.GoodStretchPort={postMessage(text){
      const {method,args}=JSON.parse(text);
      window.calls.push([method,...args]);
      if (method==="timerStatus") this.onmessage({data:JSON.stringify({available:true,notifications:true})});
    }};
  });
  const url=pathToFileURL(resolve(__dirname,"../../dist/index.html")).href;
  const action=(p,a)=>p.locator(`[data-action="${a}"]:visible`).first().click();
  try {
    const a=await ctx.newPage();
    await a.goto(url);
    await acknowledge(a);
    await action(a,"timer"); await action(a,"jump");
    const methods=await a.evaluate(()=>window.calls.map(c=>c[0]));
    for (const method of ["setTheme","scheduleTimer","cancelTimer","setKeepScreenOn","haptic"]) assert.ok(methods.includes(method));
    await a.locator('#tabs [data-value="Lift"]').click();
    await action(a,"picker");
    await a.locator('[data-action="category"][data-value="Chest"]').click();
    await a.locator('[data-action="addLift"][data-value="Flat Barbell Bench Press"]').click();
    await a.fill('[data-lift="weight"]',"100");
    await a.fill('[data-lift="reps"]',"5");
    await action(a,"commitSet");
    await a.waitForSelector(".editable");
    await a.evaluate(()=>window.__goodstretchHandleBack());
    const b=await ctx.newPage();
    await b.goto(url);
    for (const p of [a,b]) {
      await action(p,"nav"); await p.locator('#tabs [data-value="Lift"]').click();
      await action(p,"openExercise"); await action(p,"editSet");
      await p.fill('[data-lift="reps"]',p===a ? "6" : "7");
    }
    await action(a,"commitSet");
    await a.waitForSelector(".editable:has-text('6 reps')");
    await action(b,"commitSet");
    await b.waitForSelector("#toast:has-text('Set has changed')");
    await b.reload();
    await b.locator('#tabs [data-value="Lift"]').click();
    assert.equal(await b.locator(".setLine").count(),1);
    assert.match(await b.locator(".setLine").innerText(),/6 reps/);
    await a.evaluate(()=>window.__goodstretchHandleBack());
    for (const p of [a,b]) {
      await action(p,"routines");
      await p.fill("#routineName",p===a ? "First lift" : "Second lift");
    }
    await Promise.all([a,b].map(p=>action(p,"saveRoutine")));
    for (const p of [a,b]) for (const name of ["First lift","Second lift"])
      await p.locator('dialog [data-action="template"]').filter({hasText:name}).waitFor();
    await action(a,"deleteRoutine");
    await action(a,"confirmDeleteRoutine");
    await b.waitForFunction(()=>document.querySelectorAll('dialog [data-action="deleteRoutine"]').length===1);
    console.log("PASS simultaneous routine saves and live delete refresh in both tabs");
    assert.deepEqual(errors,[]);
    console.log("PASS AndroidX port mock, workout creation and reload, IndexedDB stale-tab conflict");
  } finally { await ctx.close(); }
}
async function safetyTabs(browser,mode) {
  const ctx=await browser.newContext({viewport:{width:390,height:844}});
  ctx.setDefaultTimeout(5000);
  const url=pathToFileURL(resolve(__dirname,"../../dist/index.html")).href;
  try {
    if (mode==="storage") await ctx.addInitScript(()=>{window.BroadcastChannel=undefined;});
    const a=await ctx.newPage(), b=await ctx.newPage();
    if (["stale","foreground"].includes(mode)) await b.addInitScript(()=>{window.BroadcastChannel=class {postMessage(){}};});
    await a.goto(url);
    await acknowledge(a);
    await a.locator('#tabs [data-value="Progress"]').click();
    await b.goto(url);
    await b.locator('[data-action="timer"]').first().click();
    await b.locator('#tabs [data-value="Lift"]').click();
    await b.locator('[data-action="routines"]').click();
    await b.locator('[data-action="template"]').first().click();
    await b.locator('[data-action="openExercise"]').first().click();
    await b.fill('[data-lift="weight"]',"80");
    await b.fill('[data-lift="reps"]',"5");
    await b.locator('[data-action="restTimer"]').click();
    await b.waitForSelector("#rest button");
    await b.focus('[data-lift="weight"]');
    for (const name of ["backPain","morningStiffness"]) await a.check('[name="'+name+'"][value="0"]');
    await a.check('[name="flag"][value="weakness"]');
    await a.click("#checkIn button.primary");
    await a.waitForSelector(".alert");
    if (mode==="foreground") await b.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
    if (mode==="stale") {
      await b.click('[data-action="commitSet"]');
      await b.waitForSelector("#toast:has-text('Safety alert active')");
    }
    await b.waitForSelector(".alert");
    assert.equal(await b.locator("#rest button,.saveSet").count(),0);
    const rows=await b.evaluate(async()=>{
      const result=req=>new Promise(resolve=>{req.onsuccess=()=>resolve(req.result);});
      const db=await result(indexedDB.open("goodstretch_v4"));
      const tx=db.transaction(["sets","kv"]);
      const [count,{value}]=await Promise.all([result(tx.objectStore("sets").count()),result(tx.objectStore("kv").get("state"))]);
      db.close();
      return [count,value.timer,value.rest];
    });
    assert.deepEqual(rows,[0,null,null]);
    console.log("PASS cross-tab safety, cancelled timers and zero committed sets",mode);
  } finally { await ctx.close(); }
}
async function runSuite() {
  const channel = process.env.CHROME_CHANNEL || (require("node:fs").existsSync(chromium.executablePath()) ? undefined : "chrome");
  const browser = await chromium.launch({headless:true,channel});
  try {
    await require("./welcome.cjs")(browser);
    await require("./agent-routines.cjs")(browser);
    await require("./community.cjs")(browser,acknowledge);
    await require("./swipe.cjs")(browser);
    for (const mode of ["broadcast","storage","foreground","stale"]) await safetyTabs(browser,mode);
    await nativeRoundTrip(browser);
    for (const [w,h,theme] of [[390,844,"dark"],[390,844,"light"],[1440,900,"dark"]]) await walk(browser,w,h,theme);
  }
  finally { await browser.close(); }
}

if (require.main === module) runSuite().catch(error => { console.error(error); process.exitCode = 1; });
else require("@playwright/test").test("Lift", runSuite);
