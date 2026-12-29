const assert = require("node:assert/strict");
const {resolve} = require("node:path");
const {pathToFileURL} = require("node:url");
const url = pathToFileURL(resolve(__dirname,"../../dist/index.html")).href;

async function history(page,seed=false) {
  return page.evaluate(async seed=>{
    const get = request=>new Promise(resolve=>{ request.onsuccess=()=>resolve(request.result); });
    const db = await get(indexedDB.open("goodstretch_v4"));
    const tx = db.transaction(["events","sets","kv"],seed ? "readwrite" : "readonly");
    const events = tx.objectStore("events");
    if (seed) {
      for (const [day,k] of [[10,"session"],[17,"session"],[19,"assess"],[22,"habit"],[23,"assess"]]) {
        const date = "2026-12-"+day, id = String(day), ts = date+"T00:01:00+08:00";
        const meta = k==="assess" ? {date,id,ts,scale:5,redFlags:[],notes:"Keep",backPain:1,morningStiffness:2} : {};
        events.put({date,id,ts,meta,k,src:"lb",ref:id});
      }
      tx.objectStore("sets").put({date:"2026-12-21",id:"lift",exercise:"Press",reps:4,weightKg:10});
    }
    const [rows,{value}] = await Promise.all([get(events.getAll()),get(tx.objectStore("kv").get("state"))]);
    db.close();
    const deleted = new Set(rows.filter(e=>e.k==="delete").map(e=>e.ref));
    return {date:value.lastWelcomeDate,assessments:rows.filter(e=>e.k==="assess" && !deleted.has(e.id)).map(e=>e.meta)};
  },seed);
}

async function exercise(browser,zh) {
  const page = await browser.newPage({viewport:{width:360,height:740},hasTouch:true,timezoneId:"Asia/Hong_Kong",
    colorScheme:zh ? "dark" : "light",reducedMotion:zh ? "reduce" : "no-preference"});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  page.setDefaultTimeout(5000);
  const action = key=>page.locator(`[data-action="${key}"]:visible`).first().click();
  const modal = page.locator("dialog[open] #dailyWelcome");
  const day = n=>page.clock.setFixedTime(new Date(`2026-12-${n}T00:03:00+08:00`));
  const reloadClosed = async()=>{
    await page.reload();
    await page.waitForSelector("main > *");
    assert.equal(await page.locator("dialog[open]").count(),0);
  };
  const nav = v=>page.locator(`nav:visible [data-value="${v}"]`).click();
  const checkLimit = async score=>{
    const prompt = page.locator(".limitPrompt"), status = page.locator(".limitStatus");
    const accept = page.getByRole("button",{name:zh ? "接受" : "Accept",exact:true});
    const ignore = page.getByRole("button",{name:zh ? "忽略" : "Ignore",exact:true});
    await prompt.waitFor();
    assert.equal(await prompt.locator('[data-action="checkInLimit"]').count(),2);
    assert.ok(await prompt.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await accept.press("Enter");
    await prompt.waitFor({state:"detached"});
    assert.equal(await status.count(),0);
    assert.equal(await page.locator(".player").count(),Number(score===3));
    await reloadClosed();
    assert.equal(await prompt.count(),0);
    assert.equal(await status.count(),0);
    await nav("Progress");
    await status.waitFor();
    await ignore.click();
    await accept.waitFor();
    assert.ok(await status.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await nav("Today");
    await page.locator(".quickCheck").waitFor();
    assert.equal(await status.count(),0);
    await reloadClosed();
    assert.equal(await status.count(),0);
    await action("startAuto");
    await page.locator(".autoView").waitFor();
    await action("exitAuto");
    await nav("Progress");
    await status.waitFor();
    await accept.click();
    await ignore.waitFor();
    await nav("Today");
    assert.equal(await page.locator(".quickCheck").count(),0);
    assert.equal(await status.count(),0);
    await nav("Progress");
    await ignore.click();
    await accept.waitFor();
    await nav("Today");
    await page.locator(".quickCheck").waitFor();
    await action("done");
    await page.locator(".segments .checked").waitFor();
  };
  try {
    await day(22);
    await page.goto(url);
    await page.waitForSelector("#understandSafety");
    assert.equal(await modal.count(),0);
    if (zh) await page.locator('[data-action="welcomeLang"][data-value="zh-Hant"]').click();
    await page.check("#understandSafety");
    await action("setMode");
    await page.waitForSelector(".player");
    assert.equal(await modal.count(),0);
    await reloadClosed();
    await history(page,true);
    await day(23);
    await page.reload();
    await modal.waitFor();
    assert.equal(await page.locator("dialog .sheetGrab,dialog .dismiss").count(),0);
    assert.equal(await modal.locator(".dayDot").count(),7);
    assert.deepEqual(await modal.locator(".active + time").evaluateAll(els=>els.map(el=>el.dateTime.slice(-2))),["17","19","21","22","23"]);
    assert.equal(await modal.locator("b").innerText(),zh ? "過去 7 天有 5 天活動紀錄" : "5 active days in the last 7 days");
    assert.deepEqual(await modal.locator(".welcomeStats small").allTextContents(),zh ?
      ["連續 7 天","連續 3 週","本月 6 天"] : ["7-day streak","3-week streak","6 days this month"]);
    const delays = await modal.locator(".dayDot").evaluateAll(dots=>dots.map(d=>getComputedStyle(d).animationDelay));
    if (zh) assert.ok(await modal.evaluate(el=>[el.parentElement,...el.querySelectorAll(".dayDot,.welcomeBadge,circle")]
      .every(node=>getComputedStyle(node).animationName==="none")));
    else assert.deepEqual(delays,["0.18s","0.235s","0.29s","0.345s","0.4s","0.455s","0.51s"]);
    await page.locator("dialog").evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
    const box = await page.locator("dialog").boundingBox();
    assert.ok(Math.abs(box.y+box.height/2-370)<1 && Math.abs(box.x+box.width/2-180)<1);
    assert.ok(await page.locator("dialog").evaluate(el=>el.scrollWidth<=el.clientWidth && el.scrollHeight<=el.clientHeight));
    await modal.locator('input[value="3"]').check();
    await modal.evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
    assert.equal(await modal.locator('[role="status"]').innerText(),zh ? "今天改做溫和訓練" : "We’ll keep today gentle");
    if (process.env.LIFT_SCREEN_DIR) await page.screenshot({path:resolve(process.env.LIFT_SCREEN_DIR,zh ? "welcome-zh.png" : "welcome-en.png")});
    if (zh) {
      await action("skipWelcome");
      await modal.waitFor({state:"detached"});
      assert.equal((await history(page)).assessments.find(a=>a.id==="23").morningStiffness,2);
      await reloadClosed();
      await day(24);
      await page.reload();
      await modal.locator('input[value="4"]').check();
      await action("startToday");
      await checkLimit(4);
    } else {
      for (let score=0;score<=5;score++) {
        if (score) {
          await day(23+score);
          await page.evaluate(()=>document.dispatchEvent(new Event("visibilitychange")));
          await modal.waitFor();
        }
        await modal.locator(`input[value="${score}"]`).check();
        assert.equal(await modal.locator('[role="status"]').innerText(),score>=4 ? "Take it easy — guided exercise paused" :
          score===3 ? "We’ll keep today gentle" : "Ready for today’s routine");
        await action("startToday");
        await modal.waitFor({state:"detached"});
        const {date,assessments} = await history(page);
        assert.equal(date,"2026-12-"+(23+score));
        const rows = assessments.filter(a=>a.date===date);
        assert.equal(rows.length,1);
        assert.deepEqual([rows[0].scale,rows[0].morningStiffness],[5,score]);
        if (!score) assert.deepEqual([rows[0].notes,rows[0].backPain],["Keep",1]);
        if (score>=4) await page.getByRole("heading",{name:"Guided exercise paused"}).waitFor();
        else if (score===3) await page.getByText(/limits suggestions to a shorter routine/).waitFor();
        else assert.equal(await page.locator(".player").count(),1);
        if (score>=3) await checkLimit(score);
        await reloadClosed();
      }
      await day(29);
      await page.reload();
      await modal.waitFor();
      await page.keyboard.press("Escape");
      await modal.waitFor({state:"detached"});
      await reloadClosed();
      await page.locator(".limitPrompt").waitFor();
      assert.equal((await history(page)).assessments.length,7);
    }
    assert.deepEqual(errors,[]);
    console.log(zh ? "PASS daily welcome, Traditional Chinese, reduced motion and skip" :
      "PASS daily welcome, onboarding, activity, streaks, all six scores, merge, local midnight, routing, reload and Escape");
  } finally { await page.close(); }
}

module.exports=async browser=>{
  await exercise(browser,false);
  await exercise(browser,true);
};
