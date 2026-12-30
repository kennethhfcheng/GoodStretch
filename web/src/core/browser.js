const IN_APP_RE = /\b(?:Instagram|FBAN|FBAV|FB_IAB|Line|MicroMessenger|WeChat|Threads|Barcelona|BytedanceWebview|Musical_ly|TikTok)\b/i;
const IOS_RE = /\b(?:iPhone|iPad|iPod)\b/i;
const IOS_ALT_BROWSER_RE = /\b(?:CriOS|FxiOS|EdgiOS|OPiOS)\b/i;

export function detectInAppBrowser(ua = typeof navigator !== "undefined" ? navigator.userAgent : "") {
  const text = String(ua || "");
  const match = text.match(IN_APP_RE);
  if (!match) return null;
  return {
    app: match[0],
    browser: IOS_RE.test(text) ? "Safari" : "Chrome"
  };
}

export function detectIosBrowser(
  ua = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0
) {
  const text = String(ua || "");
  const isIos = IOS_RE.test(text) || (/\bMacintosh\b/i.test(text) && maxTouchPoints > 1);
  if (!isIos || IN_APP_RE.test(text)) return null;
  return { safari: !IOS_ALT_BROWSER_RE.test(text) && /\bSafari\b/i.test(text) };
}

export function shouldShowBrowserHint({
  ua = typeof navigator !== "undefined" ? navigator.userAgent : "",
  isAndroidApp = false,
  standalone = false,
  dismissed = false,
  protocol = typeof location !== "undefined" ? location.protocol : "https:"
} = {}) {
  if (isAndroidApp || standalone || dismissed || protocol === "file:") return null;
  return detectInAppBrowser(ua);
}

export function detectInstallHint({
  ua = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0,
  isAndroidApp = false,
  standalone = false,
  dismissedInApp = false,
  dismissedInstall = false,
  canPromptInstall = false,
  protocol = typeof location !== "undefined" ? location.protocol : "https:"
} = {}) {
  if (isAndroidApp || standalone || protocol === "file:") return null;
  const inApp = detectInAppBrowser(ua);
  if (inApp) return dismissedInApp ? null : { kind: "inapp", ...inApp };
  if (dismissedInstall) return null;
  if (canPromptInstall) return { kind: "prompt" };
  const ios = detectIosBrowser(ua, maxTouchPoints);
  if (ios) return { kind: "ios", ...ios };
  return null;
}
