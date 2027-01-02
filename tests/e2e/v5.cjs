const assert = require("node:assert/strict");
const {resolve} = require("node:path");
const {pathToFileURL} = require("node:url");
const file = pathToFileURL(resolve(__dirname,"../../dist/index.html")).href;

async function exercise(browser,width,height,lang) {
  const page = await browser.newPage({viewport:{width,height},colorScheme:"light",hasTouch:width<=800});
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  page.setDefaultTimeout(5000);
  const el=(a,v)=>page.locator(`[data-action="${a}"]${v ? `[data-value="${v}"]` : ""}:visible`).first();
  const click=(a,v)=>el(a,v).click();
  const nav=v=>page.locator(`nav:visible [data-value="${v}"]`).click();
  const screenshot=async name=>{
    if (process.env.V5_SCREEN_DIR) await page.screenshot({path:resolve(process.env.V5_SCREEN_DIR,`${width}-${lang}-${name}.png`)});
  };
  const fits=async()=>{
    const boxes=await page.locator("nav:visible button").evaluateAll(items=>items.map(b=>{
      const r=b.getBoundingClientRect();
      return [r.x,r.right,r.height,b.scrollWidth-b.clientWidth];
    }));
    assert.equal(boxes.length,5);
    for (const [x,right,h,overflow] of boxes) assert.ok(x>=0 && right<=width && h>=44 && overflow<=0,JSON.stringify(boxes));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  };
  try {
    // The file build has no fetchable speech packs. Exercise recovery without
    // relying on a particular Cantonese system voice being installed.
    if (lang==="zh-Hant") await page.addInitScript(()=>{
      Object.defineProperty(window,"speechSynthesis",{value:undefined});
    });
    await page.goto(file);
    await click("welcomeLang",lang);
    const modal = await page.locator("dialog[open]").boundingBox();
    assert.ok(Math.abs(modal.y+modal.height/2-height/2)<1 && Math.abs(modal.x+modal.width/2-width/2)<1);
    assert.equal(await page.locator(".sheetGrab").count(),0);
    assert.ok(await el("setMode","full").isDisabled());
    await screenshot("welcome");
    await page.check("#understandSafety");
    await click("setMode","full");
    await page.waitForSelector(".player");
    await fits();
    const controls=await page.locator(".player .stageOverlay button").evaluateAll(items=>items.map(b=>{
      const {top,bottom,height,left,right}=b.getBoundingClientRect();
      return {action:b.dataset.action,top,bottom,height,left,right,overflow:b.scrollWidth-b.clientWidth};
    }));
    assert.deepEqual(controls.map(b=>b.action),["stageView","stageView","pause","speed"]);
    const stageBox = await page.locator(".player .stage").boundingBox();
    for (const [i,b] of controls.entries()) {
      assert.ok(b.top>=stageBox.y && b.bottom<=stageBox.y+stageBox.height && b.height<=32 && b.overflow<=0 &&
        b.left>=(controls[i-1]?.right ?? 0) && b.right<=width,JSON.stringify({controls,stageBox}));
    }
    assert.equal(await page.locator("header, .plans, .rhythm, .player .riskPill, .player .cueList, input[type=file]").count(),0);
    assert.equal(await page.locator(".player .stageModes .autoStart").count(),0);
    const autoBox = await page.locator(".player .stageBar .autoStart").boundingBox();
    assert.ok(autoBox.y >= stageBox.y + stageBox.height && autoBox.width >= stageBox.width - 4, JSON.stringify({stageBox,autoBox}));
    const doneBox = await el("done").boundingBox();
    assert.ok(doneBox.y + doneBox.height <= height, JSON.stringify({doneBox,height}));
    if (width <= 800) {
      const tabHeights = () => page.locator("#tabs .tabLabel").evaluateAll(labels => labels.map(label =>
        getComputedStyle(label).opacity === "1" && label.getBoundingClientRect().height > 0
          ? label.closest("button").getBoundingClientRect().height : 0));
      const heights = await tabHeights();
      assert.equal(heights.length,5);
      assert.ok(heights.every(h => h >= 44));
      await page.locator("#tabs button").first().hover();
      assert.deepEqual(await tabHeights(),heights);
      await screenshot("today-tabs-hover");
      await page.mouse.move(10, 10);
      assert.deepEqual(await tabHeights(),heights);
    }
    assert.equal(await el("extend").count(),0);
    await screenshot("today");
    await nav("Settings");
    assert.equal(await el("theme","auto").getAttribute("aria-pressed"),"true");
    await click("theme","dark");
    assert.equal(await page.locator("html").getAttribute("data-theme"),"dark");
    await page.emulateMedia({colorScheme:"dark"});
    await click("theme","light");
    assert.equal(await page.locator("html").getAttribute("data-theme"),"light");
    await click("theme","auto");
    await click("figure","female");
    await fits();
    const layout=await page.locator("#voiceLang").evaluate(select=>{
      const group=document.querySelector('[data-action="voiceGender"]').closest('.stageModes[role="group"]');
      const row=group.parentElement, style=getComputedStyle(select);
      const text=document.createRange();
      text.selectNodeContents(row.firstChild);
      const label=text.getBoundingClientRect(), buttons=group.getBoundingClientRect();
      const measure=document.createElement("canvas").getContext("2d");
      measure.font=style.font;
      const widest=Math.max(...Array.from(select.options,o=>measure.measureText(o.text).width));
      const available=select.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-24;
      return {widest,available,fullWidth:select.offsetWidth>=row.clientWidth-1,
        label:row.firstChild.textContent.trim(),group:group.getAttribute("aria-label"),
        gap:buttons.left-label.right,aligned:label.top>=buttons.top && label.bottom<=buttons.bottom,
        inside:buttons.right<=row.getBoundingClientRect().right+.5 && group.scrollWidth<=group.clientWidth};
    });
    assert.ok(layout.fullWidth && layout.widest<=layout.available,JSON.stringify(layout));
    assert.ok(layout.label && layout.label===layout.group && layout.gap>=6 && layout.aligned && layout.inside,JSON.stringify(layout));
    await page.locator("#voiceLang").evaluate(el=>el.scrollIntoView({block:"center"}));
    await screenshot("settings");
    await click("about","credits");
    await fits();
    assert.match(await page.locator(".about").innerText(),/Z-Anatomy.*BodyParts3D.*Blender Studio/s);
    await click("about","sources");
    await fits();
    assert.equal(await page.locator(".about details").count(),5);
    await page.locator(".about summary").nth(1).click();
    assert.match(await page.locator(".about details[open]").innerText(),/END OF TERMS AND CONDITIONS/);
    await page.evaluate(()=>window.__goodstretchHandleBack());
    assert.ok(await el("theme","auto").isVisible());
    await nav("Today");
    await page.waitForSelector('video[poster*="female/"]');
    const old=await page.locator("video").elementHandle();
    await page.emulateMedia({colorScheme:"light"});
    await page.waitForSelector('html[data-theme="light"]');
    assert.equal(await old.evaluate(el=>el.isConnected),false);
    assert.equal(await page.locator(".stage").evaluate(e=>getComputedStyle(e).backgroundColor),"rgb(239, 243, 247)");
    await click("checkIn");
    const card=page.locator("#checkIn");
    const top=(await card.boundingBox()).y;
    assert.ok(top>=0 && top<height/2,`Check-in top ${top}`);
    assert.equal(await card.locator(".scale input").count(),12);
    await page.check('[name="backPain"][value="2"]');
    await page.check('[name="morningStiffness"][value="1"]');
    await screenshot("checkin");
    await card.locator("button.primary").click();
    await click("checkIn");
    assert.ok(await page.locator("details[open] > #checkIn").isVisible());
    assert.match(await page.locator(".ledgerSvg").textContent(),/2\/5/);
    await nav("Today");
    await click("startAuto");
    await page.waitForSelector('.autoView[data-phase="ready"] [data-code="E02"]');
    if (lang==="zh-Hant") {
      await page.waitForSelector('.autoView[data-paused="true"]');
      assert.match(await page.locator(".autoHeading").innerText(),/重試/);
      assert.ok((await el("exitAuto").boundingBox()).y+44<=height);
      await click("toggleVoice");
      await click("pauseAuto");
      await page.waitForSelector('.autoView[data-paused="false"]');
    }
    await click("skipAuto");
    await page.waitForSelector('.autoView[data-phase="active"] video[poster*="female/"]');
    await screenshot("auto");
    assert.ok((await el("exitAuto").boundingBox()).y+44<=height);
    assert.equal(await el("toggleMusic").getAttribute("aria-pressed"),"true");
    await click("toggleMusic");
    assert.equal(await el("toggleMusic").getAttribute("aria-pressed"),"false");
    assert.equal(await el("toggleVoice").getAttribute("aria-pressed"),String(lang!=="zh-Hant"));
    assert.ok(await page.locator(".autoFooter button").evaluateAll(buttons=>buttons.every(b=>{
      const r=b.getBoundingClientRect();
      return r.left>=0 && r.right<=innerWidth && r.height>=44 && r.bottom<=innerHeight;
    })));
    await click("toggleMusic");
    await click("pauseAuto");
    await page.waitForSelector('.autoView[data-paused="true"]');
    await click("pauseAuto");
    await click("skipAuto");
    await page.waitForSelector('.autoView[data-phase="ready"] [data-code="E04"]');
    await click("prevAuto");
    await page.waitForSelector('.autoView[data-phase="ready"] [data-code="E02"]');
    await click("exitAuto");
    await fits();
    assert.deepEqual(errors,[]);
    console.log(`PASS ${width}×${height} ${lang} welcome, tabs, theme, offline attribution, check-in and Auto controls`);
  } finally { await page.close(); }
}

async function fullSession(browser) {
  const page=await browser.newPage({viewport:{width:360,height:740}});
  page.setDefaultTimeout(4000);
  const errors=[];
  page.on("pageerror",err=>errors.push(err.message));
  const jump=ms=>page.evaluate(ms=>{window.offset+=ms;},ms);
  const click=a=>page.locator(`[data-action="${a}"]:visible`).first().click();
  try {
    await page.addInitScript(()=>{
      window.offset=0;
      const now=Date.now;
      Date.now=()=>now()+window.offset;
      window.hide=hidden=>{
        Object.defineProperty(document,"hidden",{configurable:true,value:hidden});
        document.dispatchEvent(new Event("visibilitychange"));
      };
    });
    await page.goto(file);
    await page.check("#understandSafety");
    await click("setMode");
    await click("startAuto");
    await page.waitForSelector('.autoView[data-phase="ready"] [data-code="E02"]');
    assert.equal(await page.locator("#autoSeconds").innerText(),"15");
    await jump(15100);
    await page.getByText("Inhale",{exact:true}).waitFor();
    assert.equal(await page.locator(".autoAura").evaluate(e=>getComputedStyle(e).animationDuration),"10s");
    await jump(4050);
    await page.getByText("Exhale",{exact:true}).waitFor();
    await page.evaluate(()=>window.hide(true));
    await page.getByText("Paused",{exact:true}).waitFor();
    const before=await page.locator("#autoSeconds").innerText();
    await jump(90000);
    await page.evaluate(()=>window.hide(false));
    await click("pauseAuto");
    assert.equal(await page.locator("#autoSeconds").innerText(),before);
    const phases=[];
    for (let count=0; count<45 && !await page.locator(".celebrateCard").count(); count++) {
      const active=await page.locator(".autoView").elementHandle();
      const [phase,sec,side]=await active.evaluate(e=>[e.dataset.phase,+e.querySelector("#autoSeconds").innerText,e.querySelector(".stageWrap").dataset.side]);
      if (phase==="ready") assert.equal(sec,15);
      if (phase==="switch") assert.equal(sec,7);
      phases.push([phase,sec,side]);
      await jump(sec*1000+100);
      await active.waitForElementState("hidden");
    }
    assert.ok(phases.some(([phase,sec])=>phase==="rest" && sec===15));
    assert.equal(phases.filter(([p])=>p==="ready").length,5);
    assert.equal(phases.filter(([p])=>p==="switch").length,5);
    assert.ok(phases.some(([phase,sec,side])=>phase==="active" && sec===20 && side==="R"));
    await page.getByText("Day 1 complete — nice work!").waitFor();
    const rows=await page.evaluate(async()=>{
      const get=req=>new Promise(resolve=>{req.onsuccess=()=>resolve(req.result);});
      const db=await get(indexedDB.open("goodstretch_v4"));
      const events=await get(db.transaction("events").objectStore("events").getAll());
      db.close();
      return events;
    });
    assert.equal(rows.filter(e=>e.k==="move").length,6);
    assert.equal(new Set(rows.filter(e=>e.k==="move").map(e=>e.meta.index)).size,6);
    assert.equal(rows.filter(e=>e.k==="session").length,1);
    await click("replayDay");
    await page.waitForSelector(".player");
    assert.deepEqual(errors,[]);
    console.log(`PASS complete Auto day, ${phases.length} phases, hidden pause, six unique moves, one session and replay`);
  } finally { await page.close(); }
}
module.exports=async browser=>{
  for (const [w,h,lang] of [[360,740,"en"],[360,740,"zh-Hant"],[1440,900,"en"]]) await exercise(browser,w,h,lang);
  await fullSession(browser);
};
