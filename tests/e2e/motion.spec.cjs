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
const clip = (key, figure) => figure === "female" ? manifest[key].figures.female : manifest[key];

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
      if (figure === "female" || registry[key].formStill) {
        assert.equal(item.formStill, base + "-form.webp");
        assert.equal(item.formStillWorkingSide, side[key]);
      }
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
    ".html":"text/html", ".js":"text/javascript", ".json":"application/json",
    ".mp4":"video/mp4", ".webp":"image/webp", ".png":"image/png", ".svg":"image/svg+xml"
  };
  const server = createServer((req, res) => {
    if (!/^\/app\/[\w./-]*$/.test(req.url) || req.url.includes("..")) return res.writeHead(404).end();
    const name = req.url.slice(5) || "index.html";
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
  const page = await browser.newPage({ viewport:{width:390,height:844}, ...options });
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
  await page.getByRole("button", {name:"Continue",exact:true}).click();
  await page.locator(".holdRing").waitFor();
  return {page, errors, requests};
}

async function setFigure(page, figure) {
  await click(page, "settings");
  await click(page, "figure", figure);
  assert.equal(await button(page, "figure", figure).getAttribute("aria-pressed"), "true");
  await click(page, "close");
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

async function form(page, key, figure) {
  const item = clip(key, figure);
  const src = item.formStill || "art/" + key + "-hold.webp";
  const image = page.locator(".stage img.formStill");
  await image.waitFor();
  await image.evaluate(img => img.decode());
  assert.equal(await image.getAttribute("src"), src);
  assert.equal(await image.getAttribute("data-form-src"), src);
  assert.equal(await image.getAttribute("data-renderer"), "illustrated");
  assert.ok(await image.getAttribute("alt"));
  assert.equal(await page.locator(".stage video,canvas[data-ex]").count(), 0);
  const glow = page.locator(".formGlow");
  if (key === "E06" && figure === "male") {
    const background = await glow.evaluate(el => getComputedStyle(el).backgroundImage);
    assert.equal(background.match(/radial-gradient/g)?.length, 2);
  } else assert.equal(await glow.count(), 0);
}

async function details(page, key) {
  await click(page, "detail", key.slice(0,3));
  if (key.endsWith("heel-tap")) await click(page, "variant");
  assert.equal(await page.locator("dialog .stageWrap").getAttribute("data-mode"), manifest[key].variant);
}

async function localLibrary(browser) {
  const {page, errors, requests} = await open(browser, file);
  await click(page, "nav", "Moves");
  for (const figure of figures) {
    await setFigure(page, figure);
    for (const key of keys) {
      await details(page, key);
      await playing(page, clip(key, figure));
      await click(page, "stageView", "form");
      await form(page, key, figure);
      await click(page, "close");
    }
    console.log("PASS file playback, HUD, duration and Form for all 23", figure, "clips");
  }
  assert.ok(!requests.some(url => url.endsWith("/motion/manifest.json") || /^https?:/.test(url)));
  assert.deepEqual(errors, []);
  await page.close();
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
    await form(page, "E06", figure);
    await mirrored(".formStill", true);
    if (figure === "male") await mirrored(".formGlow", true);
    await click(page, "side", "R");
    await mirrored(".formStill", false);
    await click(page, "side", "L");
    await click(page, "stageView", "motion");
    await playing(page, clip("E06", figure));
    await mirrored("video", true);
    await click(page, "pause");
    assert.equal(await page.locator("video").evaluate(v => v.paused), true);
    await click(page, "speed");
    assert.equal(await page.locator("video").evaluate(v => v.playbackRate), 0.65);
    await click(page, "speed");
    assert.equal(await page.locator("video").evaluate(v => v.playbackRate), 1);
    await click(page, "pause");
    await click(page, "stageView", "form");
  }
  await click(page, "stageView", "video");
  assert.equal(await page.locator("iframe").count(), 0);
  await page.getByText("Inline video requires HTTPS").waitFor();
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS reduced motion, E06 glow, mirroring, controls and offline Video fallback");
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
  await click(page, "stageView", "form");
  await form(page, "E06", "female");
  await page.waitForFunction(async () => !!await caches.match("motion/female/E06-form.webp"));
  await page.context().setOffline(true);
  await page.reload();
  await page.locator(".holdRing").waitFor();
  assert.equal(await page.locator("html").getAttribute("data-figure"), "female");
  assert.ok(await page.evaluate(() => !!window.GOODSTRETCH_LOCALES["zh-Hant"]));
  await click(page, "nav", "Moves");
  await details(page, "E06");
  await playing(page, clip("E06", "female"));
  await click(page, "stageView", "form");
  await form(page, "E06", "female");
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS hosted blob LRU, eviction, offline reload, locale, Female motion and Form");
}

async function unavailable(browser, url) {
  const {page, errors, requests} = await open(browser, url, {serviceWorkers:"block"});
  await click(page, "nav", "Moves");
  await setFigure(page, "female");
  await page.route("**/motion/female/E06.mp4", route => route.abort());
  await details(page, "E06");
  await form(page, "E06", "female");
  await click(page, "close");
  // Use a different move so the first decoded image cannot satisfy this request.
  await page.route("**/motion/female/E07.mp4", route => route.abort());
  await page.route("**/motion/female/E07-form.webp", route => route.abort());
  await details(page, "E07");
  const missing = page.locator('dialog [data-renderer="unavailable"]');
  await missing.waitFor();
  assert.equal(await missing.innerText(), "Form image unavailable");
  assert.ok(!requests.some(path => /\/art\/E0[67]-hold\.webp$/.test(path)));
  assert.equal(await page.locator("dialog video,dialog .formGlow,dialog .formStill").count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
  console.log("PASS failed Female playback falls back to the correct still or unavailable message");
}

(async () => {
  inventory();
  const channel = process.env.CHROME_CHANNEL || (existsSync(chromium.executablePath()) ? undefined : "chrome");
  const browser = await chromium.launch({headless:true, channel});
  try {
    await localLibrary(browser);
    await reducedAndMirrored(browser);
    const {server, url} = await serve();
    try {
      await hosted(browser, url);
      await unavailable(browser, url);
    }
    finally { server.close(); }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
