const assert=require("node:assert/strict");
const {resolve}=require("node:path");
const {pathToFileURL}=require("node:url");

module.exports=async function agentRoutines(browser) {
  const ctx=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,serviceWorkers:"block"});
  ctx.setDefaultTimeout(5000);
  const page=await ctx.newPage(), errors=[], videos=[];
  const root=resolve(__dirname,"../../dist"), origin="https://goodstretch.test/";
  const raw=JSON.stringify({schema:"goodstretch.routine.v1",name:"頸部 · Desk",useYoutubeInAuto:true,
    moves:[{name:"Wall cue",cue:"Keep your neck long",youtube:"https://youtu.be/Abc-def_109?t=1m30s&end=110",hold:5,bilateral:true},
      {name:"No video"},{id:"E06",video:{id:"QdkE6Tdgpvk"}}]});
  const hash="#routine="+Buffer.from(raw).toString("base64url");
  const action=(a,v)=>page.locator('[data-action="'+a+'"]'+(v===undefined ? "" : '[data-value="'+v+'"]')+":visible").first().click();
  const command=func=>page.waitForFunction(f=>window.received?.at(-1)===f,func);
  const accept=async()=>{
    await page.check("#understandSafety");
    await action("setMode","full");
    await page.waitForSelector("#youtubeAuto");
    assert.equal(await page.isChecked("#youtubeAuto"),false);
  };
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if (url.hostname==="www.youtube-nocookie.com") {
      videos.push(url);
      return route.fulfill({contentType:"text/html",body:`<script>
        addEventListener("message",e=>parent.postMessage(JSON.parse(e.data).func,"*"));
        parent.postMessage("loaded","*");
      </script>`});
    }
    if (url.origin+"/"===origin && !url.pathname.includes(".."))
      return route.fulfill({path:resolve(root,url.pathname.slice(1)||"index.html")});
    return route.abort();
  });
  await page.addInitScript(()=>{
    window.received=[];
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{window.copied=text;}}});
    addEventListener("message",e=>{ if(e.origin==="https://www.youtube-nocookie.com") received.push(e.data); });
  });
  try {
    await page.goto(origin+"index.html"+hash);
    await page.waitForSelector("#understandSafety");
    assert.equal(await page.locator("#youtubeAuto").count(),0);
    await accept();
    assert.equal(new URL(page.url()).hash,"");
    assert.equal(await page.locator(".routinePreview li").count(),3);
    assert.match(await page.textContent(".routinePreview"),/頸部 · Desk/);
    await action("acceptRoutine","");
    await page.waitForSelector(".cueCard");
    await action("startAuto");
    await page.waitForSelector(".autoView .cueCard");
    await page.evaluate(()=>location.hash="#routine="+btoa("{}").replace(/=+$/,""));
    await page.waitForSelector("#toast:has-text('Invalid routine')");
    assert.equal(await page.getAttribute(".autoView","data-paused"),"false");
    await action("skipAuto");
    await page.waitForSelector('.autoView[data-phase="active"]');
    assert.equal(videos.length,0);
    await action("exitAuto");
    await action("stageView","video");
    await command("loaded");
    await action("stageView","motion");
    await page.evaluate(h=>location.hash=h,hash);
    await page.waitForSelector("#youtubeAuto");
    assert.equal(await page.isChecked("#youtubeAuto"),false);
    await page.check("#youtubeAuto");
    await action("acceptRoutine","save");
    await page.waitForSelector("dialog",{state:"hidden"});
    assert.equal(videos.length,1);
    await action("sessions");
    await page.locator('dialog [data-action="editStretch"]:not([data-value=""])').click();
    assert.equal(await page.isChecked("#youtubeAuto"),true);
    await action("shareRoutine");
    const shared=new URL(await page.evaluate(()=>window.copied));
    assert.equal(shared.origin,origin.slice(0,-1));
    assert.match(shared.hash,/^#routine=[\w-]+$/);
    const sent=JSON.parse(Buffer.from(shared.hash.slice(9),"base64url").toString("utf8"));
    assert.equal(sent.name,"頸部 · Desk");
    assert.ok(!sent.useYoutubeInAuto);
    assert.equal(sent.moves[0].video.start,90);
    await action("close");
    await page.evaluate(()=>received.length=0);
    await action("startAuto");
    await command("loaded");
    assert.equal(videos.length,2);
    assert.equal(videos[1].pathname,"/embed/Abc-def_109");
    for (const [k,v] of Object.entries({autoplay:"1",enablejsapi:"1",start:"90",end:"110"}))
      assert.equal(videos[1].searchParams.get(k),v);
    assert.match(await page.textContent(".autoFooter"),/YouTube audio/);
    await action("skipAuto");
    await action("pauseAuto");
    await command("pauseVideo");
    await action("pauseAuto");
    await command("playVideo");
    await page.evaluate(()=>{
      Object.defineProperty(document,"hidden",{value:true,configurable:true});
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await command("pauseVideo");
    await page.evaluate(()=>delete document.hidden);
    await action("pauseAuto");
    await command("playVideo");
    assert.equal(videos.length,2);
    await action("skipAuto");
    await page.waitForSelector(".autoView .cueCard");
    assert.equal(await page.locator("iframe").count(),0);
    await action("skipAuto");
    await action("skipAuto");
    await command("loaded");
    assert.equal(videos.at(-1).pathname,"/embed/QdkE6Tdgpvk");
    await action("localAuto");
    await page.waitForSelector('.stageWrap[data-code="E06"][data-view="motion"]');
    assert.equal(await page.locator("iframe").count(),0);
    await action("exitAuto");
    await page.evaluate(()=>location.hash="#routine=!!!");
    await page.waitForSelector("#toast:has-text('Invalid routine')");
    assert.equal(new URL(page.url()).hash,"");
    await action("sessions");
    await action("importRoutine");
    await page.fill("#routineJson",raw);
    await action("previewRoutine");
    assert.equal(await page.isChecked("#youtubeAuto"),false);
    await action("close");
    await action("sessions");
    await action("editStretch","");
    await page.fill("#stretchName","Desk routine");
    await action("addStretch","");
    for (const [k,v] of Object.entries({name:"Wall tuck",cue:"Ready",link:"Abc-def_109",start:"5",end:"9"}))
      await page.fill('[data-field="'+k+'"]',v);
    await page.check('[data-field="bilateral"]');
    assert.ok(await page.evaluate(()=>document.querySelector("dialog").scrollWidth<=document.querySelector("dialog").clientWidth));
    await action("saveStretch");
    await page.getByText("Desk routine",{exact:true}).click();
    await page.waitForSelector(".cueCard:has-text('Wall tuck')");
    assert.equal(await page.locator(".sideToggle").count(),1);
    await action("sessions");
    await action("importRoutine");
    const chooser=page.waitForEvent("filechooser");
    await action("pickRoutine");
    await (await chooser).setFiles({name:"desk.json",mimeType:"application/json",buffer:Buffer.from(raw)});
    await page.check("#youtubeAuto");
    await action("acceptRoutine","");
    await page.waitForSelector("dialog",{state:"hidden"});
    await ctx.setOffline(true);
    await action("startAuto");
    await page.waitForSelector(".stageFallback:has-text('Offline')");
    await action("skipAuto");
    await page.waitForSelector('.autoView[data-phase="active"]');
    await action("exitAuto");
    await ctx.setOffline(false);
    await page.unroute("**/*");
    await page.goto(pathToFileURL(resolve(root,"index.html")).href+hash);
    await accept();
    await page.check("#youtubeAuto");
    await action("acceptRoutine","");
    await action("startAuto");
    await page.waitForSelector(".stageFallback:has-text('Offline')");
    for (let i=0;i<4;i++) await action("skipAuto");
    await page.waitForSelector('.autoView [data-code="E06"][data-view="motion"]');
    assert.equal(await page.locator("iframe").count(),0);
    // RT2-7: the last of 100 segments must be reachable without widening the page.
    await action("exitAuto");
    // V-7: Escape while a real Web Lock delays Start Now must preserve Swipe on reload.
    await action("swipeBuilder");
    await page.locator('.swipeBuilder [data-value="like"]').click();
    await page.locator('.swipeBuilder [data-value="manual"]').click();
    await page.waitForSelector('.player [data-code="E04"]');
    await page.evaluate(h=>location.hash=h,hash);
    await page.waitForSelector(".routinePreview");
    await page.evaluate(()=>new Promise(ready=>{
      navigator.locks.request("goodstretch_db",()=>new Promise(release=>{
        window.releaseLaunch = release;
        ready();
      }));
    }));
    try {
      await action("acceptRoutine","");
      await page.waitForFunction(async()=>(await navigator.locks.query()).pending.some(l=>l.name==="goodstretch_db"));
      await page.keyboard.press("Escape");
      await page.waitForSelector("dialog",{state:"hidden"});
    } finally {
      await page.evaluate(()=>{
        window.releaseLaunch();
        return navigator.locks.request("goodstretch_db",()=>{});
      });
    }
    await page.reload();
    await page.waitForSelector('.player [data-code="E04"]');
    const long = {schema:"goodstretch.routine.v1",name:"Long",moves:Array.from({length:100},()=>({id:"E04"}))};
    await page.evaluate(h=>location.hash=h,"#routine="+Buffer.from(JSON.stringify(long)).toString("base64url"));
    await action("acceptRoutine","");
    await page.waitForSelector('.segments [data-value="99"]');
    for (const [width,height] of [[390,844],[360,740]]) {
      await page.setViewportSize({width,height});
      const segments = page.locator(".segments");
      assert.ok(await segments.evaluate(el=>el.scrollWidth>el.clientWidth &&
        [...el.children].every(b=>b.getBoundingClientRect().width>=24) &&
        document.documentElement.scrollWidth<=document.documentElement.clientWidth));
      // V-8: dragging the overflow strip must scroll it without changing the player.
      if (width===390) {
        await segments.scrollIntoViewIfNeeded();
        const box = await segments.boundingBox();
        const cdp = await ctx.newCDPSession(page);
        const touch = (type,dx)=>cdp.send("Input.dispatchTouchEvent",{type,touchPoints:dx==null ? [] :
          [{x:box.x+box.width-25-dx,y:box.y+box.height/2}]});
        await touch("touchStart",0);
        for (const dx of [30,70,110,150]) await touch("touchMove",dx);
        await touch("touchEnd");
        await page.waitForFunction(()=>document.querySelector(".segments").scrollLeft>48);
        assert.equal(await segments.locator(".current").getAttribute("data-value"),"0");
        await cdp.detach();
      }
      await segments.locator("button").last().click();
      await page.waitForSelector('.segments .current[data-value="99"]');
      assert.ok(await segments.evaluate(el=>el.lastElementChild.getBoundingClientRect().right<=el.getBoundingClientRect().right+1));
      await segments.locator("button").first().click();
    }
    assert.deepEqual(errors,[]);
    console.log("PASS agent handoff, consent, manual video, mixed Auto media, pause/resume, offline, custom editor and file import");
  } finally { await ctx.close(); }
};
