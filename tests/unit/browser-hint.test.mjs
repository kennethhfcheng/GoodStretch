import test from "node:test";
import assert from "node:assert/strict";
import { detectInAppBrowser, shouldShowBrowserHint } from "../../web/src/core/browser.js";

test("detectInAppBrowser identifies social in-app WebViews and target system browser", () => {
  const igIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22C152 Instagram 360.0.0.21.90";
  const igAndroid = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Instagram 360.0.0.21.90";
  const fbIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/22C152 [FBAN/FBIOS;FBAV/490.0.0]";
  const lineIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/15E148 Safari Line/14.19.0";
  const wechatAndroid = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36 MicroMessenger/8.0.50";
  const threadsIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/22C152 Barcelona 355.0";

  assert.deepEqual(detectInAppBrowser(igIos), { app: "Instagram", browser: "Safari" });
  assert.deepEqual(detectInAppBrowser(igAndroid), { app: "Instagram", browser: "Chrome" });
  assert.deepEqual(detectInAppBrowser(fbIos), { app: "FBAN", browser: "Safari" });
  assert.deepEqual(detectInAppBrowser(lineIos), { app: "Line", browser: "Safari" });
  assert.deepEqual(detectInAppBrowser(wechatAndroid), { app: "MicroMessenger", browser: "Chrome" });
  assert.deepEqual(detectInAppBrowser(threadsIos), { app: "Barcelona", browser: "Safari" });

  const safari = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
  const chrome = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
  assert.equal(detectInAppBrowser(safari), null);
  assert.equal(detectInAppBrowser(chrome), null);
  assert.equal(detectInAppBrowser(""), null);
});

test("shouldShowBrowserHint suppresses banner in native Android app, installed PWA, file protocol, or when dismissed", () => {
  const igIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/22C152 Instagram 360.0";
  assert.deepEqual(shouldShowBrowserHint({ ua: igIos, protocol: "https:" }), { app: "Instagram", browser: "Safari" });
  assert.equal(shouldShowBrowserHint({ ua: igIos, isAndroidApp: true, protocol: "https:" }), null);
  assert.equal(shouldShowBrowserHint({ ua: igIos, standalone: true, protocol: "https:" }), null);
  assert.equal(shouldShowBrowserHint({ ua: igIos, dismissed: true, protocol: "https:" }), null);
  assert.equal(shouldShowBrowserHint({ ua: igIos, protocol: "file:" }), null);
});
