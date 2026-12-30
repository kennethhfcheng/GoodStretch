import test from "node:test";
import assert from "node:assert/strict";
import { detectInAppBrowser, detectInstallHint, detectIosBrowser, shouldShowBrowserHint } from "../../web/src/core/browser.js";

const IG_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22C152 Instagram 360.0.0.21.90";
const IG_ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 Instagram 360.0.0.21.90";
const SAFARI_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const CHROME_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";
const CHROME_ANDROID = "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

test("detectInAppBrowser identifies social in-app WebViews and target system browser", () => {
  const fbIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/22C152 [FBAN/FBIOS;FBAV/490.0.0]";
  const lineIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/15E148 Safari Line/14.19.0";
  const wechatAndroid = "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36 MicroMessenger/8.0.50";
  const threadsIos = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) Mobile/22C152 Barcelona 355.0";

  assert.deepEqual(detectInAppBrowser(IG_IOS), { app: "Instagram", browser: "Safari" });
  assert.deepEqual(detectInAppBrowser(IG_ANDROID), { app: "Instagram", browser: "Chrome" });
  assert.deepEqual(detectInAppBrowser(fbIos), { app: "FBAN", browser: "Safari" });
  assert.deepEqual(detectInAppBrowser(lineIos), { app: "Line", browser: "Safari" });
  assert.deepEqual(detectInAppBrowser(wechatAndroid), { app: "MicroMessenger", browser: "Chrome" });
  assert.deepEqual(detectInAppBrowser(threadsIos), { app: "Barcelona", browser: "Safari" });

  assert.equal(detectInAppBrowser(SAFARI_IOS), null);
  assert.equal(detectInAppBrowser(CHROME_ANDROID), null);
  assert.equal(detectInAppBrowser(""), null);
});

test("detectIosBrowser distinguishes iOS Safari, iOS Chrome, iPadOS desktop mode, and macOS desktop", () => {
  assert.deepEqual(detectIosBrowser(SAFARI_IOS, 5), { safari: true });
  assert.deepEqual(detectIosBrowser(CHROME_IOS, 5), { safari: false });
  assert.deepEqual(detectIosBrowser(IPAD_DESKTOP, 5), { safari: true });
  assert.equal(detectIosBrowser(IPAD_DESKTOP, 0), null);
  assert.equal(detectIosBrowser(IG_IOS, 5), null);
  assert.equal(detectIosBrowser(CHROME_ANDROID, 5), null);
});

test("detectInstallHint prioritizes in-app WebView, then Android/Chrome prompt, then iOS Safari guide", () => {
  assert.deepEqual(
    detectInstallHint({ ua: IG_IOS, protocol: "https:", canPromptInstall: true }),
    { kind: "inapp", app: "Instagram", browser: "Safari" }
  );
  assert.deepEqual(
    detectInstallHint({ ua: CHROME_ANDROID, protocol: "https:", canPromptInstall: true }),
    { kind: "prompt" }
  );
  assert.equal(
    detectInstallHint({ ua: CHROME_ANDROID, protocol: "https:", canPromptInstall: false }),
    null
  );
  assert.deepEqual(
    detectInstallHint({ ua: SAFARI_IOS, maxTouchPoints: 5, protocol: "https:" }),
    { kind: "ios", safari: true }
  );
  assert.equal(
    detectInstallHint({ ua: SAFARI_IOS, maxTouchPoints: 5, protocol: "https:", dismissedInstall: true }),
    null
  );
  assert.equal(
    detectInstallHint({ ua: SAFARI_IOS, maxTouchPoints: 5, protocol: "https:", standalone: true }),
    null
  );
  assert.equal(
    detectInstallHint({ ua: CHROME_ANDROID, protocol: "https:", canPromptInstall: true, isAndroidApp: true }),
    null
  );
});

test("shouldShowBrowserHint suppresses banner in native Android app, installed PWA, file protocol, or when dismissed", () => {
  assert.deepEqual(shouldShowBrowserHint({ ua: IG_IOS, protocol: "https:" }), { app: "Instagram", browser: "Safari" });
  assert.equal(shouldShowBrowserHint({ ua: IG_IOS, isAndroidApp: true, protocol: "https:" }), null);
  assert.equal(shouldShowBrowserHint({ ua: IG_IOS, standalone: true, protocol: "https:" }), null);
  assert.equal(shouldShowBrowserHint({ ua: IG_IOS, dismissed: true, protocol: "https:" }), null);
  assert.equal(shouldShowBrowserHint({ ua: IG_IOS, protocol: "file:" }), null);
});
