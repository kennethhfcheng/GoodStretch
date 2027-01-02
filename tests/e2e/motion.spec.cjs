// Run after npm run build. Use a browser with an H.264 decoder.
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { once } = require("node:events");
const { readFileSync, existsSync } = require("node:fs");
const { resolve, extname } = require("node:path");
const { pathToFileURL } = require("node:url");
const { chromium } = require("playwright-core");
const manifest = require("../../dist/motion/manifest.json");
const root = resolve(__dirname, "../../dist");
const file = pathToFileURL(resolve(root, "index.html")).href;
const keys = Object.keys(manifest).sort();
const figures = ["male", "female"];
const side = {
  E05:"right", E06:"right", E07:"right", E08:"right", E09:"right",
  "E11-full-reach":"right", "E11-heel-tap":"right", E12:"right",
  S01:"right", S02:"left", S03:"left", S06:"right", U03:"left"
};
const clip = (key, figure) => manifest[key].figures[figure];

function inventory() {
  assert.equal(keys.length, 23);
  for (const figure of figures) {
    const registry = require("../../data/motion/registry" + (figure === "female" ? "_female" : "") + ".json");
    assert.deepEqual(Object.keys(registry).sort(), keys);
    for (const key of keys) {
      const item = clip(key, figure);
      const base = "motion/" + (figure === "female" ? "female/" : "") + key;
      assert.equal(item.variant, registry[key].variant);
      assert.equal(item.src, base + ".mp4");
      assert.equal(item.poster, base + "-poster.webp");
      assert.equal(item.workingSide, side[key]);
      assert.ok(!("formStill" in item));
      const bright = "motion/" + (figure === "female" ? "female/" : "") + "bright/" + key;
      assert.equal(item.bright.mp4, bright + ".mp4");
      assert.equal(item.bright.src, item.bright.mp4);
      assert.equal(item.bright.poster, bright + "-poster.webp");
      assert.equal(item.bright.sha256, registry[key].bright.src);
      assert.equal(item.bright.posterSha256, registry[key].bright.poster);
      assert.deepEqual(item.phases, manifest[key].phases);
      let end = 0;
      for (const [start, next, action] of item.phases) {
        assert.equal(start, end, key);
        assert.ok(next > start && item.labels[action]?.trim(), key);
        end = next;
      }
      assert.equal(end, item.duration);
    }
  }
}

// Serve only emitted files under a project subpath, like Pages.
async function serve() {
  const types = {
    ".html":"text/html", ".css":"text/css", ".js":"text/javascript", ".json":"application/json",
    ".mp3":"audio/mpeg", ".mp4":"video/mp4", ".webp":"image/webp", ".png":"image/png", ".svg":"image/svg+xml"
  };
  const server = createServer((req, res) => {
    const path = req.url.split("?")[0];
    if (!/^\/app\/[\w./-]*$/.test(path) || path.includes("..")) return res.writeHead(404).end();
    const name = path.slice(5) || "index.html";
    try {
      const bytes = readFileSync(resolve(root, name));
      res.writeHead(200, {"Content-Type":types[extname(name)] || "text/plain"}).end(bytes);
    } catch { res.writeHead(404).end(); }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return { server, url:"http://127.0.0.1:" + server.address().port + "/app/" };
}

const button = (page, action, value) =>
  page.locator('[data-action="' + action + '"]' + (value == null ? "" : '[data-value="' + value + '"]') + ":visible").first();
const click = (page, action, value) => button(page, action, value).click();

async function open(browser, url, options = {}) {
  const page = await browser.newPage({ viewport:{width:390,height:844}, colorScheme:"dark", ...options });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("console", message => {
    if (/Content Security Policy/i.test(message.text())) errors.push(message.text());
  });
  const requests = [];
  page.on("request", request => requests.push(request.url()));
  await page.addInitScript(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    window.revoked = [];
    URL.revokeObjectURL = url => { window.revoked.push(url); revoke(url); };
  });
  await page.goto(url);
  await page.check("#understandSafety");
  await page.getByRole("button", {name:"Start stretching",exact:true}).click();
  await page.locator(".holdRing").waitFor();
  return {page, errors, requests};
}

async function setFigure(page, figure) {
  const previous = await page.locator("#tabs [aria-current]").getAttribute("data-value");
  await click(page, "nav", "Settings");
  await click(page, "figure", figure);
  assert.equal(await button(page, "figure", figure).getAttribute("aria-pressed"), "true");
  await click(page, "nav", previous);
  assert.equal(await page.locator("html").getAttribute("data-figure"), figure);
}

async function playing(page, item) {
  await page.waitForFunction(poster => {
    const v = document.querySelector(".stage video");
    return v?.getAttribute("poster") === poster && v.readyState >= 2 && !v.paused &&
      v.currentTime > 0 && Number(v.parentElement.dataset.time) > 0;
  }, item.poster);
  const video = page.locator(".stage video");
  assert.equal(await video.count(), 1);
  const data = await video.evaluate(v => ({
    src:v.src, duration:v.duration, label:v.getAttribute("aria-label"),
    hud:v.parentElement.querySelector("b").textContent,
    loop:v.loop, muted:v.muted, width:v.videoWidth, height:v.videoHeight
  }));
  assert.equal(data.duration, item.duration, item.src);
  assert.ok(data.width > 0 && data.height > 0 && data.loop && data.muted && data.label);
  assert.ok(Object.values(item.labels).includes(data.hud), data.hud);
  if (page.url().startsWith("file:")) assert.ok(data.src.endsWith(item.src), data.src);
  else assert.match(data.src, /^blob:/);
  return data.src;
}

async function poster(page, key, figure) {
  const image = page.locator(".motionPoster");
  await image.waitFor();
  await image.evaluate(img => img.decode());
  assert.equal(await image.getAttribute("src"), clip(key, figure).poster);
  assert.ok(await image.getAttribute("alt"));
  assert.equal(await page.locator(".stage video").count(), 0);
  assert.equal(await button(page,"playMotion").count(), 1);
}

async function details(page, key) {
  await click(page, "detail", key.slice(0,3));
  if (key.endsWith("heel-tap")) await click(page, "variant");
  assert.equal(await page.locator("dialog .stageWrap").getAttribute("data-mode"), manifest[key].variant);
}

async function localLibrary(browser, colorScheme) {
  const {page, errors, requests} = await open(browser, file, {colorScheme});
  await click(page, "nav", "Moves");
  for (const figure of figures) {
    await setFigure(page, figure);
    for (const key of keys) {
      await details(page, key);
      const item = clip(key, figure);
      await playing(page, colorScheme === "light" ? {...item, ...item.bright} : item);
      assert.equal(await page.locator("dialog [data-action=stageView]").count(), 2);
      assert.equal(await page.locator("dialog [data-action=startAuto]").count(), 0);
      assert.equal(await page.locator("dialog details").count(), 3);
      await click(page, "close");
    }
    console.log("PASS file playback, HUD, duration and controls for all 23", figure, colorScheme, "clips");
  }
  assert.ok(!requests.some(url => url.endsWith("/motion/manifest.json") || /^https?:/.test(url)));
  assert.deepEqual(errors, []);
  await page.close();
}

async function posterOverlayClearance(browser) {
  for (const [lang, colorScheme] of [["en", "dark"], ["zh-Hant", "dark"], ["en", "light"], ["zh-Hant", "light"]]) {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme, reducedMotion: "reduce" });
    page.setDefaultTimeout(10000);
    await page.goto(file);
    if (lang !== "en") await click(page, "welcomeLang", lang);
    await page.check("#understandSafety");
    if (lang === "en") await page.getByRole("button", { name: "Start stretching", exact: true }).click();
    else await click(page, "setMode", "full");
    await page.locator(".holdRing").waitFor();
    const check = async selector => {
      await page.locator(selector).waitFor();
      const box = await page.locator(".player .stageWrap").evaluate((wrap, sel) => {
        const rect = s => wrap.querySelector(s)?.getBoundingClientRect().toJSON();
        const img = wrap.querySelector(".motionPoster");
        return {
          stage: rect(".stage"),
          pill: rect(sel),
          controls: rect(".stageOverlay"),
          padTop: img ? parseFloat(getComputedStyle(img).paddingTop) : 0
        };
      }, selector);
      const info = JSON.stringify({ lang, colorScheme, selector, ...box });
      assert.ok(box.pill.top >= box.stage.top, info);
      assert.ok(box.pill.bottom <= box.stage.top + box.padTop, info);
      assert.ok(box.pill.bottom < box.controls.top, info);
    };
    await check(".posterPlay");
    await click(page, "move", "5");
    await check(".posterCaption");
    await page.close();
  }
  console.log("PASS poster overlay clearance above motionPoster in EN and zh-Hant (dark and light)");
}

async function reducedAndMirrored(browser) {
  const {page, errors, requests} = await open(browser, file, { reducedMotion:"reduce" });
  await click(page, "sessions");
  await page.locator('dialog [data-action="choose"][data-value="morning"]').click();
  await click(page, "move", "3");
  assert.ok(!requests.some(url => url.endsWith(".mp4")));
  const mirrored = async (selector, expected) => {
    const wrap = page.locator(".stageWrap");
    assert.equal(await wrap.evaluate(w => w.classList.contains("mirrored")), expected);
    assert.equal(await page.locator(selector).evaluate(el => getComputedStyle(el).transform.startsWith("matrix(-1")), expected);
  };
  for (const figure of figures) {
    await setFigure(page, figure);
    await poster(page, "E06", figure);
    await mirrored(".motionPoster", true);
    await click(page, "side", "R");
    await mirrored(".motionPoster", false);
    await click(page, "side", "L");
    await click(page, "playMotion");
    await playing(page, clip("E06", figure));
    await mirrored("video", true);
    await click(page, "pause");
    assert.equal(await page.locator("video").evaluate(v => v.paused), true);
    await click(page, "speed");
    assert.equal(await page.locator("video").evaluate(v => v.playbackRate), 0.65);
    await click(page, "speed");
    assert.equal(await page.locator("video").evaluate(v => v.playbackRate), 1);
    await click(page, "pause");
  }
  await click(page, "stageView", "video");
  assert.equal(await page.locator("iframe").count(), 0);
  await page.getByText("Inline video requires HTTPS").waitFor();
  assert.ok(await page.evaluate(()=>window.__goodstretchHandleBack()));
  await poster(page,"E06","female");
  await click(page,"stageView","video");
  await page.locator(".stageBar [data-action=startAuto]").click();
  await page.locator(".autoView").waitFor();
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS reduced motion, poster, mirroring, controls and offline Video fallback");
}

async function hosted(browser, url) {
  const {page, errors, requests} = await open(browser, url);
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  await click(page, "nav", "Moves");
  const visit = async key => {
    await details(page, key);
    const src = await playing(page, manifest[key]);
    await click(page, "close");
    return src;
  };
  const first = await visit("E01");
  const second = await visit("E02");
  await visit("E03");
  assert.equal(await visit("E01"), first);
  await visit("E04");
  const revoked = await page.evaluate(() => window.revoked);
  assert.ok(revoked.includes(second) && !revoked.includes(first));
  assert.notEqual(await visit("E02"), second);
  assert.ok(requests.some(path => path.endsWith("/motion/manifest.json")));
  await setFigure(page, "female");
  await details(page, "E06");
  await playing(page, clip("E06", "female"));
  await page.waitForFunction(async () => !!await caches.match("motion/female/E06-poster.webp"));
  const audio = require("../../dist/audio/manifest.json");
  const routine = ["shared","ex_E02","ex_E04","ex_E05","ex_E06","ex_E07","ex_E10"];
  const warm = async key => page.waitForFunction(async files => {
    const cached = await Promise.all(files.map(file => caches.match("audio/"+file)));
    return cached.every(response => response?.status === 200);
  },[...routine.map(id => audio.voices[key].shards[id].file),audio.music.file]);
  await warm("en-f");
  const initial = await page.evaluate(async () => {
    const name=(await caches.keys()).find(k=>k.startsWith("goodstretch-audio-v"));
    return (await (await caches.open(name)).keys()).map(req=>req.url.split("/").at(-1));
  });
  assert.deepEqual(initial.sort(),[...routine.map(id=>audio.voices["en-f"].shards[id].file),audio.music.file].sort());
  await click(page,"close");
  await click(page,"nav","Settings");
  for (const key of Object.keys(audio.voices)) {
    const [lang,gender] = key.split("-");
    await page.selectOption("#voiceLang",lang);
    await click(page,"voiceGender",gender==="m"?"male":"female");
    await click(page,"testVoice");
    await warm(key);
  }
  await page.context().setOffline(true);
  await page.reload();
  await page.locator(".holdRing").waitFor();
  assert.equal(await page.locator("html").getAttribute("data-figure"), "female");
  assert.ok(await page.evaluate(() => !!window.GOODSTRETCH_LOCALES["zh-Hant"]));
  const partial = await page.evaluate(async () => {
    const response = await fetch("audio/zen-loop.mp3",{headers:{Range:"bytes=32-63"}});
    return [response.status, response.headers.get("content-range"), (await response.arrayBuffer()).byteLength];
  });
  assert.deepEqual(partial,[206,"bytes 32-63/"+readFileSync(resolve(root,"audio/zen-loop.mp3")).length,32]);
  // Observe real decoded sources while the service worker is offline.
  await page.evaluate(() => {
    window.audioStarts = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      window.audioStarts.push({loop:this.loop,rate:this.playbackRate.value,offset:args[1],duration:args[2]});
      return start.apply(this,args);
    };
  });
  await click(page,"nav","Settings");
  for (const [key,pack] of Object.entries(audio.voices)) {
    const [lang,gender] = key.split("-");
    await page.selectOption("#voiceLang",lang);
    await click(page,"voiceGender",gender==="m"?"male":"female");
    await page.evaluate(()=>window.audioStarts.length=0);
    await click(page,"testVoice");
    await page.waitForFunction(()=>window.audioStarts.length===1);
    const start = await page.evaluate(()=>window.audioStarts[0]);
    assert.equal(start.offset,pack.shards.shared.cues.preview.start);
    assert.equal(start.duration,pack.shards.shared.cues.preview.end-pack.shards.shared.cues.preview.start);
    assert.ok(Math.abs(start.rate-pack.playbackRate)<1e-6);
  }
  await click(page,"nav","Today");
  await click(page,"startAuto");
  await page.waitForFunction(()=>window.audioStarts.some(s=>s.loop));
  await page.locator('.autoView[data-phase="ready"]').waitFor();
  await click(page,"skipAuto");
  await page.locator('.autoView[data-phase="active"]').waitFor();
  await click(page,"pauseAuto");
  await page.evaluate(()=>window.audioStarts.length=0);
  await click(page,"skipAuto");
  const next=await page.locator('.autoView[data-paused="true"][data-phase="ready"] [data-code]').first().getAttribute("data-code");
  assert.deepEqual(await page.evaluate(()=>window.audioStarts),[]);
  await click(page,"pauseAuto");
  const offset=audio.voices["yue-m"].shards["ex_"+next].cues["setup_"+next].start;
  await page.waitForFunction(offset=>window.audioStarts.some(s=>!s.loop && s.offset===offset),offset);
  await click(page,"pauseAuto");
  await click(page,"pauseAuto");
  await page.waitForFunction(()=>window.audioStarts.filter(s=>s.loop).length===2);
  await page.waitForFunction(offset=>window.audioStarts.filter(s=>!s.loop && s.offset===offset).length===2,offset);
  assert.equal(await page.evaluate(()=>window.audioStarts.filter(s=>!s.loop).length),2);
  await click(page,"exitAuto");
  console.log("PASS offline audio ranges, four decoded studio previews, looping music and interrupted setup replay");
  await click(page, "nav", "Moves");
  await details(page, "E06");
  await playing(page, clip("E06", "female"));
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS hosted blob LRU, eviction, offline reload, locale, Female motion and posters");
}

async function unavailable(browser, url) {
  const {page, errors, requests} = await open(browser, url, {serviceWorkers:"block"});
  await click(page, "nav", "Moves");
  await setFigure(page, "female");
  await page.route("**/motion/female/E06.mp4", route => route.abort());
  await details(page, "E06");
  await poster(page, "E06", "female");
  await page.unroute("**/motion/female/E06.mp4");
  await click(page,"playMotion");
  await playing(page,clip("E06","female"));
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS failed Female playback falls back to the correct poster and retries");
}

// Compare the actual playing blob and decoded poster against the published inventory.
async function plateChanges(browser,url) {
  const ctx = await browser.newContext({viewport:{width:390,height:844},colorScheme:"light",serviceWorkers:"block"});
  ctx.setDefaultTimeout(10000);
  await ctx.addInitScript(()=>{
    const create=URL.createObjectURL.bind(URL);
    const revoke=URL.revokeObjectURL.bind(URL);
    window.blobs=new Map();
    window.revoked=[];
    URL.createObjectURL=blob=>{
      const url=create(blob);
      window.blobs.set(url,blob);
      return url;
    };
    URL.revokeObjectURL=url=>{window.revoked.push(url);window.blobs.delete(url);revoke(url);};
  });
  try {
    const page=await ctx.newPage();
    const settings=await ctx.newPage();
    await page.goto(url);
    await page.check("#understandSafety");
    await click(page,"setMode","full");
    const current=async(figure,light,prior)=>{
      const item=clip("E02",figure);
      const media=light ? item.bright : item;
      const registry=require("../../data/motion/registry"+(figure==="female" ? "_female" : "")+".json").E02;
      const expected=light ? registry.bright : registry;
      await page.waitForFunction(p=>{
        const video=document.querySelector("video");
        return video?.getAttribute("poster")===p && video.readyState>=2 && video.currentTime>0 && !video.paused;
      },media.poster);
      if (prior) assert.ok(await page.evaluate(src=>window.revoked.includes(src),prior));
      const actual=await page.locator("video").evaluate(async video=>{
        const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",bytes)),
          n=>n.toString(16).padStart(2,"0")).join("");
        const poster=new Image();
        poster.src=video.poster;
        await poster.decode();
        const response=await fetch(video.poster);
        return {url:video.src,src:await hash(await window.blobs.get(video.src).arrayBuffer()),
          poster:await hash(await response.arrayBuffer())};
      });
      assert.equal(actual.src,expected.src,media.src);
      assert.equal(actual.poster,expected.poster,media.poster);
      return actual.url;
    };
    let src=await current("male",true);
    await settings.goto(url);
    await click(settings,"nav","Settings");
    await click(settings,"figure","female");
    src=await current("female",true,src);
    await page.locator(".stageBar [data-action=startAuto]").click();
    await page.waitForSelector(".autoView video");
    src=await current("female",true);
    await page.emulateMedia({colorScheme:"dark"});
    src=await current("female",false,src);
    await click(settings,"figure","male");
    src=await current("male",false,src);
    await click(settings,"theme","light");
    await current("male",true,src);
    await click(page,"exitAuto");
    await click(page,"nav","Moves");
    await details(page,"E02");
    src=await current("male",true);
    await click(settings,"figure","female");
    src=await current("female",true,src);
    await click(settings,"theme","dark");
    await current("female",false,src);
    console.log("PASS real Bright/Dim Male/Female MP4 and poster SHA-256 swaps on Today, Auto and Moves with stale URL revocation");
  } finally { await ctx.close(); }
}

async function runSuite() {
  inventory();
  const channel = process.env.CHROME_CHANNEL || (existsSync(chromium.executablePath()) ? undefined : "chrome");
  const browser = await chromium.launch({headless:true, channel});
  try {
    await require("./v5.cjs")(browser);
    await posterOverlayClearance(browser);
    for (const theme of ["dark", "light"]) await localLibrary(browser, theme);
    await reducedAndMirrored(browser);
    const {server, url} = await serve();
    try {
      await plateChanges(browser, url);
      await hosted(browser, url);
      await unavailable(browser, url);
    }
    finally { server.close(); }
  } finally { await browser.close(); }
}

if (require.main === module) runSuite().catch(error => { console.error(error); process.exitCode = 1; });
else require("@playwright/test").test("Motion", runSuite);
