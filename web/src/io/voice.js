import { state } from "../core/context.js";
import { currentLang } from "../core/i18n.js";

const BREATH_COOLDOWN_MS = 3400;

const defaultT = (k, vars) => vars ? k.replace(/\{(\w+)\}/g, (_, m) => vars[m] ?? "") : k;

export function autoMoveCue({ phase, moveName, cueShort = "", cursor = 0, total = 1, bilateral = false, t = defaultT }) {
  const cleanCue = String(cueShort || "").trim();
  const suffix = cleanCue ? " " + cleanCue : "";
  if (phase === "ready") {
    const left = total - cursor;
    let progress = "";
    if (total >= 4 && cursor === Math.floor(total / 2)) progress = t("Halfway there.") + " ";
    else if (left === 1) progress = t("Last stretch.") + " ";
    else if (left === 2) progress = t("2 stretches left.") + " ";
    else if (left === 3) progress = t("3 stretches left.") + " ";
    return progress + t("Next up: {name}.", { name: moveName }) + suffix;
  }
  const side = bilateral ? " " + t("Left side.") : "";
  return `${moveName}.${side}${suffix}`;
}

export function autoCountdownCue({ phase, seconds, remaining, spokenMarks, t = k => k }) {
  if (phase !== "active" || !spokenMarks) return null;
  if (seconds >= 30 && remaining === Math.floor(seconds / 2) && !spokenMarks.has("half")) {
    spokenMarks.add("half");
    return t("Halfway.");
  }
  if (seconds >= 20 && remaining === 10 && !spokenMarks.has("10s")) {
    spokenMarks.add("10s");
    return t("10 seconds left.");
  }
  return null;
}

export function createVoiceCoach(host = globalThis.window ?? globalThis, enabledFn = () => state?.voiceGuidance !== false) {
  let lastHighPriorityAt = 0;

  function synth() {
    return host?.speechSynthesis || null;
  }

  function supported() {
    return typeof synth()?.speak === "function" && typeof host?.SpeechSynthesisUtterance === "function";
  }

  function isEnabled() {
    return !!enabledFn();
  }

  function pickVoice(langCode) {
    try {
      const voices = synth()?.getVoices?.() || [];
      if (!voices.length) return null;
      if (langCode === "zh-Hant") {
        return voices.find(v => /^zh[-_](TW|HK|Hant)/i.test(v.lang)) ||
          voices.find(v => /^zh/i.test(v.lang)) || null;
      }
      return voices.find(v => /^en[-_]US$/i.test(v.lang)) ||
        voices.find(v => /^en/i.test(v.lang)) || null;
    } catch {
      return null;
    }
  }

  function stop() {
    try { synth()?.cancel?.(); } catch {}
  }

  function unlock() {
    if (!isEnabled() || !supported()) return false;
    try {
      const u = new host.SpeechSynthesisUtterance("");
      u.volume = 0;
      u.lang = currentLang() === "zh-Hant" ? "zh-TW" : "en-US";
      synth().speak(u);
      return true;
    } catch {
      return false;
    }
  }

  function speak(text, { priority = "normal", lang = currentLang(), now = Date.now() } = {}) {
    const clean = String(text || "").trim();
    if (!clean || !isEnabled() || !supported()) return false;
    if (priority === "breath" && now - lastHighPriorityAt < BREATH_COOLDOWN_MS) return false;
    try {
      const s = synth();
      s.cancel?.();
      const u = new host.SpeechSynthesisUtterance(clean);
      u.lang = lang === "zh-Hant" ? "zh-TW" : "en-US";
      u.rate = 0.96;
      u.pitch = 1;
      u.volume = 1;
      const picked = pickVoice(lang);
      if (picked) u.voice = picked;
      s.speak(u);
      if (priority !== "breath") lastHighPriorityAt = now;
      return true;
    } catch {
      return false;
    }
  }

  function resetCooldown() {
    lastHighPriorityAt = 0;
  }

  return { isEnabled, supported, unlock, speak, stop, resetCooldown };
}

export const voice = createVoiceCoach();
