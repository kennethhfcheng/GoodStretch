import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { read } from "./_fixtures.mjs";
import { client } from "./_harness.mjs";
import { createNativeBridge } from "../../web/src/io/native.js";

test("nativeBridge routes update port messages without clobbering timer status", () => {
  const sent = [];
  const received = [];
  const port = {
    postMessage(raw) { sent.push(JSON.parse(raw)); },
    onmessage: null
  };
  const win = {
    GoodStretchPort: port,
    addEventListener() {},
    __goodstretchUpdateEvent(msg) { received.push(msg); }
  };
  win.top = win;
  const bridge = createNativeBridge(win);
  assert.equal(bridge.isAndroid(), true);
  port.onmessage({data: JSON.stringify({available: true, notifications: true, exact: true, rest: {gen: 2}, hold: null})});
  assert.equal(bridge.timerStatus().rest.gen, 2);
  port.onmessage({data: JSON.stringify({type: "update", event: "info", activeVersion: "4.2.0", isOtaActive: true, repo: "kennethhfcheng/GoodStretch"})});
  assert.equal(bridge.timerStatus().rest.gen, 2);
  assert.equal(bridge.updateInfo().activeVersion, "4.2.0");
  assert.equal(bridge.updateInfo().isOtaActive, true);
  assert.equal(received.length, 1);
  assert.equal(bridge.confirmAppReady(), true);
  assert.equal(bridge.checkForUpdates(), true);
  assert.equal(bridge.installUpdate(), true);
  assert.equal(bridge.resetOta(), true);
  assert.deepEqual(sent.slice(-4).map(m => m.method), ["confirmAppReady", "checkForUpdates", "installUpdate", "resetOta"]);
});

test("Settings update UI handles OTA vs APK updates, revert action, and semver checks", () => {
  const nativeCalls = [];
  const native = {
    isAndroidApp: () => true,
    timerStatus: () => ({available: true, notifications: true, exact: true, rest: null, hold: null}),
    updateInfo: () => ({repo: "kennethhfcheng/GoodStretch", nativeVersionName: "4.1.0", activeVersion: "4.1.0", isOtaActive: false}),
    checkForUpdates: () => { nativeCalls.push("check"); return true; },
    installUpdate: () => { nativeCalls.push("install"); return true; },
    resetOta: () => { nativeCalls.push("reset"); return true; },
    confirmAppReady: () => true,
    scheduleTimer: () => true,
    cancelTimer: () => true,
    setTheme: () => true,
    setKeepScreenOn: () => true
  };
  const updateBox = {innerHTML: ""};
  const dlg = {
    open: true, innerHTML: "", scrollTop: 0,
    classList: {remove() {}, add() {}}, style: {},
    showModal() { this.open = true; }, close() { this.open = false; },
    querySelector(s) { return s === "#updateBox" ? updateBox : null; },
    querySelectorAll() { return []; }, addEventListener() {}
  };
  const doc = {
    hidden: true, activeElement: {matches: () => false},
    documentElement: {dataset: {theme: "dark"}},
    body: {append() {}, classList: {toggle() {}}},
    style: {setProperty() {}},
    addEventListener() {}, querySelectorAll() { return []; },
    querySelector(s) {
      if (s === "dialog") return dlg;
      if (s === "#updateBox") return updateBox;
      if (s === "#toast") return {};
      return this;
    }
  };
  const win = {GoodStretchAndroid: native, addEventListener() {}, scrollTo() {}, matchMedia: () => ({matches: true, addEventListener() {}})};
  const app = client({doc,win,realSheets:true,protocol:"https:",initial:{safetyAck:null}});
  assert.equal(app.compareSemver("4.2.0", "4.1.0"), 1);
  assert.equal(app.compareSemver("v4.1.0", "4.1.0"), 0);
  assert.equal(app.compareSemver("4.0.9", "4.1.0"), -1);

  app.settingsActions.checkUpdate();
  assert.deepEqual(nativeCalls, ["check"]);
  assert.match(updateBox.innerHTML, /Checking/);

  app.emit(JSON.stringify({
    type: "update", event: "status", state: "available", kind: "ota",
    version: "4.2.0", sizeBytes: 2097152, notes: "Faster animations",
    message: "Quick in-app update v4.2.0 ready"
  }));
  assert.match(updateBox.innerHTML, /Apply update \(2\.0 MB\)/);
  assert.match(updateBox.innerHTML, /Faster animations/);

  app.settingsActions.installUpdate();
  assert.deepEqual(nativeCalls, ["check", "install"]);

  app.emit(JSON.stringify({
    type: "update", event: "status", state: "available", kind: "apk",
    version: "5.0.0", sizeBytes: 3145728,
    info: {repo: "kennethhfcheng/GoodStretch", nativeVersionName: "4.1.0", activeVersion: "4.2.0", isOtaActive: true},
    message: "App update v5.0.0 available (APK install required)"
  }));
  assert.match(updateBox.innerHTML, /Download &amp; install APK|Download & install APK/);
  assert.match(updateBox.innerHTML, /Revert to built-in/);
  assert.match(updateBox.innerHTML, /OTA \(APK v4\.1\.0\)/);
  app.settingsActions.resetOta();
  assert.deepEqual(nativeCalls, ["check", "install", "reset"]);
});

test("Android hybrid updater enforces GitHub HTTPS host allowlist, SHA-256 verification, zip-slip guard, and rollback", () => {
  const updaterSrc = readFileSync(new URL("../../android/app/src/main/java/app/goodstretch/AppUpdater.kt", import.meta.url), "utf8");
  const mainSrc = readFileSync(new URL("../../android/app/src/main/java/app/goodstretch/MainActivity.kt", import.meta.url), "utf8");
  const manifestSrc = readFileSync(new URL("../../android/app/src/main/AndroidManifest.xml", import.meta.url), "utf8");
  assert.match(updaterSrc, /parsed\.protocol != "https"/);
  assert.doesNotMatch(updaterSrc, /endsWith\("\.githubusercontent\.com"\)/);
  assert.match(updaterSrc, /parsed\.port !in listOf\(-1, 443\).*parsed\.userInfo != null/);
  assert.match(updaterSrc, /host != "github\.com".*startsWith\("\/\$repo\/releases\/"\)/);
  assert.match(updaterSrc, /latest\/download\|download\//);
  assert.match(updaterSrc, /redirect && host in setOf\("objects\.githubusercontent\.com", "release-assets\.githubusercontent\.com"\)/);
  assert.match(updaterSrc, /isTrustedGithubUrl\(current, redirect = hop > 0\)/);
  assert.match(updaterSrc, /BuildConfig\.UPDATE_PUBLIC_KEY\.isNotEmpty\(\)[\s\S]*verifyManifest\(raw, downloadBytes\("\$manifestUrl\.sig"[\s\S]*parseManifest\(raw/);
  assert.match(updaterSrc, /Signature\.getInstance\("SHA256withECDSA"\)[\s\S]*verifier\.update\(raw\)[\s\S]*verifier\.verify\(signature\)/);
  assert.match(updaterSrc, /checked\.otaFiles\.isNotEmpty\(\) && checked\.otaFiles == extractedHashes/);
  assert.match(updaterSrc, /extractedHashes\.toSortedMap\(\)[\s\S]*computedHash == checked\.bundleHash/);
  assert.match(updaterSrc, /seen\.add\(outCanon\)/);
  assert.match(updaterSrc, /versionCode <= currentCode -> "none"/);
  assert.match(updaterSrc, /GET_SIGNING_CERTIFICATES[\s\S]*GET_SIGNATURES[\s\S]*getPackageArchiveInfo/);
  assert.match(updaterSrc, /archiveInfo\.packageName == context\.packageName/);
  assert.match(updaterSrc, /code\(archiveInfo\) >= code\(installed\)/);
  assert.match(updaterSrc, /certificates\(archiveInfo\) == trusted/);
  assert.match(updaterSrc, /PackageInstaller\.SessionParams[\s\S]*installer\.createSession[\s\S]*session\.commit\(callback\.intentSender\)/);
  assert.doesNotMatch(updaterSrc, /FileProvider|Intent\.ACTION_VIEW/);
  assert.match(manifestSrc, /\.InstallResultReceiver" android:exported="false"/);
  assert.match(updaterSrc, /Zip slip blocked/);
  assert.match(updaterSrc, /OTA bundle checksum mismatch/);
  assert.match(updaterSrc, /APK checksum mismatch/);
  assert.match(updaterSrc, /pendingBootAttempts > 2/);
  assert.match(updaterSrc, /ACTION_MANAGE_UNKNOWN_APP_SOURCES/);
  assert.match(mainSrc, /updater\.onAppStart\(\)/);
  assert.match(mainSrc, /updater\.isOtaActive\(\)[\s\S]*updater\.openAsset\(assetPath\) \?: return notFoundResponse\(\)/);
  assert.match(mainSrc, /pendingShares\.size >= 5[\s\S]*streamUri\.scheme != "content"[\s\S]*resolveContentProvider[\s\S]*shareReader\.execute/);
  assert.match(mainSrc, /newSingleThreadExecutor\(\)/);
  assert.match(mainSrc, /JSONObject\.quote\(payload\).*2028.*2029/);
  assert.match(mainSrc, /"X-Content-Type-Options" to "nosniff"/);
  assert.doesNotMatch(mainSrc, /Access-Control-Allow-Origin/);
  assert.match(mainSrc, /AppUpdater\.INSTALL_PERMISSION_REQUEST/);
  assert.match(manifestSrc, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
});

test("Updater enforces both length limits before writing manifest or file bytes", () => {
  const source = read("android/app/src/main/java/app/goodstretch/AppUpdater.kt");
  const stream = source.slice(source.indexOf("private fun streamDownload("), source.indexOf("private fun downloadBytes("));
  assert.match(stream, /openTrustedConnection\(url\)[\s\S]*check\(length <= maxBytes\)[\s\S]*openOutput\(\)/);
  assert.match(stream, /total \+= count\s+check\(total <= maxBytes\)[^\n]*\s+output\.write\(buffer, 0, count\)/);
  assert.match(stream, /finally\s*\{\s*connection\.disconnect\(\)/);
  assert.match(source, /downloadBytes\([^{}]+\{\s*val bytes = ByteArrayOutputStream\(\)\s*streamDownload\(url, maxBytes,/);
  assert.match(source, /downloadFile\(url: String,[^{]+\{\s*val digest = MessageDigest\.getInstance\("SHA-256"\)\s*streamDownload\(url, maxBytes,[^{]+\{\s*DigestOutputStream\(FileOutputStream\(dest\), digest\)/);
});

test("Service worker checks scope, status, response type and redirects before writes",()=>{
  const sw=read("dist/sw.js");
  assert.match(sw,/url\.href\.startsWith\(self\.registration\.scope\)[\s\S]*url\.href\.slice/);
  assert.match(sw,/response\.status === 200 && response\.type === "basic" && !response\.redirected/);
  assert.equal((sw.match(/cacheable\(response\)/g)||[]).length,4);
  assert.doesNotMatch(sw,/\.addAll\(/);
});

test("External video is opt-in and Android and CSP prohibit cleartext requests",()=>{
  const main="android/app/src/main/";
  const kt=read(main+"java/app/goodstretch/MainActivity.kt");
  assert.match(kt,/WebSettings\.MIXED_CONTENT_NEVER_ALLOW/);
  assert.match(kt,/shouldInterceptRequest[\s\S]*?if \(uri.scheme != "https"\) return notFoundResponse\(\)/);
  assert.match(read(main+"AndroidManifest.xml"),/usesCleartextTraffic="false"/);
  assert.match(read(main+"res/xml/network_security_config.xml"),/cleartextTrafficPermitted="false"/);
  const html=read("dist/index.html");
  assert.ok(html.includes("https://www.youtube-nocookie.com/embed/"));
  assert.ok(html.includes("frame-src https://www.youtube-nocookie.com; connect-src 'self' https://api.github.com;"));
  assert.ok(html.includes("Video loads an external YouTube player."));
  assert.ok(!html.includes("https://www.youtube.com/embed/"));
});

test("Service worker serves 206 Partial Content byte ranges for iOS Safari video playback",async()=>{
  const sw=read("dist/sw.js");
  const sliceFn=vm.runInNewContext(`${sw.slice(sw.indexOf("async function sliceRange"),sw.indexOf("async function cacheAsset"))}; sliceRange`,{Response});
  const payload=new Uint8Array([0,1,2,3,4,5,6,7,8,9]);
  const full=()=>new Response(payload,{status:200,headers:{"Content-Type":"video/mp4"}});

  const probe=await sliceFn(full(),"bytes=0-1");
  assert.equal(probe.status,206);
  assert.equal(probe.headers.get("Content-Range"),"bytes 0-1/10");
  assert.equal(probe.headers.get("Accept-Ranges"),"bytes");
  assert.equal(probe.headers.get("Content-Length"),"2");
  assert.equal(probe.headers.get("Content-Type"),"video/mp4");
  assert.deepEqual([...new Uint8Array(await probe.arrayBuffer())],[0,1]);

  const openEnd=await sliceFn(full(),"bytes=6-");
  assert.equal(openEnd.status,206);
  assert.equal(openEnd.headers.get("Content-Range"),"bytes 6-9/10");
  assert.deepEqual([...new Uint8Array(await openEnd.arrayBuffer())],[6,7,8,9]);

  const suffix=await sliceFn(full(),"bytes=-3");
  assert.equal(suffix.status,206);
  assert.equal(suffix.headers.get("Content-Range"),"bytes 7-9/10");
  assert.deepEqual([...new Uint8Array(await suffix.arrayBuffer())],[7,8,9]);

  for (const bad of ["bytes=10-12","bytes=5-2","bytes=-","bytes=-0","items=0-1"]) {
    const res=await sliceFn(full(),bad);
    assert.equal(res.status,416);
    assert.equal(res.headers.get("Content-Range"),"bytes */10");
  }
});
