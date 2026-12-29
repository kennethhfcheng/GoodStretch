const IN_APP_RE = /\b(?:Instagram|FBAN|FBAV|FB_IAB|Line|MicroMessenger|WeChat|Threads|Barcelona|BytedanceWebview|Musical_ly|TikTok)\b/i;
const IOS_RE = /\b(?:iPhone|iPad|iPod)\b/i;

export function detectInAppBrowser(ua = typeof navigator !== "undefined" ? navigator.userAgent : "") {
  const text = String(ua || "");
  const match = text.match(IN_APP_RE);
  if (!match) return null;
  return {
    app: match[0],
    browser: IOS_RE.test(text) ? "Safari" : "Chrome"
  };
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
