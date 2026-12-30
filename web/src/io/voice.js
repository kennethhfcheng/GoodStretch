import { state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { currentLang } from "../core/i18n.js";

const BREATH_COOLDOWN_MS = 3400;
const defaultT = (k, vars) => vars ? k.replace(/\{(\w+)\}/g, (_, m) => vars[m] ?? "") : k;

const CANTONESE_CUES = {
  "Inhale": "慢慢吸氣",
  "Exhale": "慢慢呼氣",
  "Halfway there.": "已經做咗一半。",
  "Last stretch.": "最後一個動作。",
  "2 stretches left.": "仲有 2 個動作。",
  "3 stretches left.": "仲有 3 個動作。",
  "Next up: {name}.": "下一個動作，{name}。",
  "Left side.": "由左邊開始。",
  "Begin.": "開始。",
  "Begin. Left side.": "開始，由左邊開始。",
  "Switch sides.": "換邊。",
  "Switch to right side.": "換去右邊。",
  "Rest {n} seconds.": "休息 {n} 秒。",
  "Set {n} of {total}.": "第 {n} 組，共 {total} 組。",
  "Halfway.": "過咗一半。",
  "10 seconds left.": "仲有 10 秒。",
  "Routine complete. Nice work!": "今日完成晒啦，做得好好！",
  "Take a slow, calm breath in. GoodStretch voice guidance is ready.": "慢慢深呼吸，放鬆身體。GoodStretch 廣東話語音已經準備好。"
};

const VOICE_PATTERNS = {
  en: {
    female: /samantha|karen|moira|serena|tessa|ava|allison|zoe|aria|jenny|emma|sonia|libby|zira|google us english(?!.*male)|google uk english female|female|en-us-x-(?:sfg|tpc|iob|tpf)|en-gb-x-(?:gba|rjs|fis)/i,
    male: /daniel|alex|aaron|arthur|oliver|gordon|evan|nathan|guy|christopher|andrew|ryan|david|mark|google uk english male|google us english.*male|\bmale\b|en-us-x-(?:iom|tpd|iol)|en-gb-x-(?:gbd|gbb|rjm)/i
  },
  yue: {
    female: /sin-?ji|hiumaan|hiugaai|tracy|kwai|female|zh-hk-x-hko|yue-hk-x-yud|google 粵語(?!.*男)/i,
    male: /wanlung|danny|kwok|\bmale\b|男|zh-hk-x-hkm|yue-hk-x-yum/i
  }
};

export function resolveVoiceLang(pref = state?.voiceLang, uiLang = currentLang()) {
  if (pref === "en" || pref === "yue") return pref;
  return uiLang === "zh-Hant" ? "yue" : "en";
}

export function resolveVoiceGender(pref = state?.voiceGender, figure = state?.figure) {
  if (pref === "male" || pref === "female") return pref;
  return figure === "male" ? "male" : "female";
}

export function voicePhrase(key, vars, voiceLang = resolveVoiceLang()) {
  const template = voiceLang === "yue" ? (CANTONESE_CUES[key] ?? key) : key;
  return defaultT(template, vars);
}

export function voiceMoveCopy(moveId, voiceLang = resolveVoiceLang()) {
  const ex = DATA.exercises?.[moveId];
  if (!ex) return { name: moveId, cueShort: "" };
  if (voiceLang === "yue") {
    const host = typeof window !== "undefined" ? window : globalThis;
    const tr = host.GOODSTRETCH_LOCALES?.["zh-Hant"]?.exercises?.[moveId];
    return {
      name: tr?.shortName || tr?.name || ex.shortName || ex.name || moveId,
      cueShort: tr?.cueShort || ex.cueShort || ""
    };
  }
  return {
    name: ex.shortName || ex.name || moveId,
    cueShort: ex.cueShort || ""
  };
}

export function autoMoveCue({ phase, moveName, cueShort = "", cursor = 0, total = 1, bilateral = false, voiceLang = resolveVoiceLang(), t }) {
  const say = t || ((k, vars) => voicePhrase(k, vars, voiceLang));
  const cleanCue = String(cueShort || "").trim();
  const suffix = cleanCue ? " " + cleanCue : "";
  if (phase === "ready") {
    const left = total - cursor;
    let progress = "";
    if (total >= 4 && cursor === Math.floor(total / 2)) progress = say("Halfway there.") + " ";
    else if (left === 1) progress = say("Last stretch.") + " ";
    else if (left === 2) progress = say("2 stretches left.") + " ";
    else if (left === 3) progress = say("3 stretches left.") + " ";
    return progress + say("Next up: {name}.", { name: moveName }) + suffix;
  }
  const side = bilateral ? " " + say("Left side.") : "";
  const sep = voiceLang === "yue" ? "。" : ".";
  return `${moveName}${sep}${side}${suffix}`;
}

export function autoCountdownCue({ phase, seconds, remaining, spokenMarks, voiceLang = resolveVoiceLang(), t }) {
  if (phase !== "active" || !spokenMarks) return null;
  const say = t || ((k, vars) => voicePhrase(k, vars, voiceLang));
  if (seconds >= 30 && remaining === Math.floor(seconds / 2) && !spokenMarks.has("half")) {
    spokenMarks.add("half");
    return say("Halfway.");
  }
  if (seconds >= 20 && remaining === 10 && !spokenMarks.has("10s")) {
    spokenMarks.add("10s");
    return say("10 seconds left.");
  }
  return null;
}

export function pickCalmVoice(voices, voiceLang = "en", gender = "female") {
  if (!Array.isArray(voices) || !voices.length) return { voice: null, matchedGender: false };
  const langMatch = voiceLang === "yue"
    ? v => /^(?:zh[-_]HK|yue(?:[-_]HK|[-_]Hant)?)$/i.test(v.lang) || /cantonese|粵語|廣東話|hong kong/i.test(v.name || "")
    : v => /^en(?:[-_](?:US|GB|AU|CA|IE|NZ))?/i.test(v.lang);
  const candidates = voices.filter(langMatch);
  const pool = candidates.length ? candidates : (
    voiceLang === "yue" ? voices.filter(v => /^zh/i.test(v.lang)) : voices.filter(v => /^en/i.test(v.lang))
  );
  if (!pool.length) return { voice: null, matchedGender: false };

  const patterns = VOICE_PATTERNS[voiceLang] || VOICE_PATTERNS.en;
  const want = gender === "male" ? patterns.male : patterns.female;
  const other = gender === "male" ? patterns.female : patterns.male;
  const preferQuality = list =>
    list.find(v => /enhanced|premium|natural|neural|siri/i.test(v.name || "")) ||
    list.find(v => v.localService) ||
    list[0];

  const exact = pool.filter(v => want.test(`${v.name || ""} ${v.voiceURI || ""}`));
  if (exact.length) return { voice: preferQuality(exact), matchedGender: true };
  const neutral = pool.filter(v => !other.test(`${v.name || ""} ${v.voiceURI || ""}`));
  if (neutral.length) return { voice: preferQuality(neutral), matchedGender: false };
  return { voice: preferQuality(pool), matchedGender: false };
}

export function createVoiceCoach(
  host = globalThis.window ?? globalThis,
  optionsFn = () => ({
    enabled: state?.voiceGuidance !== false,
    lang: resolveVoiceLang(state?.voiceLang, currentLang()),
    gender: resolveVoiceGender(state?.voiceGender, state?.figure)
  })
) {
  let lastHighPriorityAt = 0;
  let cachedVoices = [];

  function synth() {
    return host?.speechSynthesis || null;
  }

  function refreshVoices() {
    try {
      const list = synth()?.getVoices?.() || [];
      if (list.length) cachedVoices = list;
    } catch {}
    return cachedVoices;
  }

  try {
    refreshVoices();
    synth()?.addEventListener?.("voiceschanged", refreshVoices);
  } catch {}

  function supported() {
    return typeof synth()?.speak === "function" && typeof host?.SpeechSynthesisUtterance === "function";
  }

  function isEnabled() {
    const cfg = optionsFn();
    return typeof cfg === "boolean" ? cfg : cfg?.enabled !== false;
  }

  function currentOptions() {
    const cfg = optionsFn();
    if (typeof cfg === "boolean") return { enabled: cfg, lang: resolveVoiceLang(), gender: resolveVoiceGender() };
    return {
      enabled: cfg?.enabled !== false,
      lang: cfg?.lang || resolveVoiceLang(),
      gender: cfg?.gender || resolveVoiceGender()
    };
  }

  function stop() {
    try { synth()?.cancel?.(); } catch {}
  }

  function unlock() {
    const cfg = currentOptions();
    if (!cfg.enabled || !supported()) return false;
    try {
      refreshVoices();
      const u = new host.SpeechSynthesisUtterance("");
      u.volume = 0;
      u.lang = cfg.lang === "yue" ? "zh-HK" : "en-US";
      synth().speak(u);
      return true;
    } catch {
      return false;
    }
  }

  function speak(text, { priority = "normal", lang, gender, now = Date.now(), force = false } = {}) {
    const cfg = currentOptions();
    const clean = String(text || "").trim();
    if (!clean || (!force && !cfg.enabled) || !supported()) return false;
    if (priority === "breath" && now - lastHighPriorityAt < BREATH_COOLDOWN_MS) return false;
    const targetLang = lang === "zh-Hant" ? "yue" : (lang || cfg.lang);
    const targetGender = gender || cfg.gender;
    try {
      const s = synth();
      s.cancel?.();
      const u = new host.SpeechSynthesisUtterance(clean);
      const { voice: picked, matchedGender } = pickCalmVoice(refreshVoices(), targetLang, targetGender);
      u.lang = picked?.lang || (targetLang === "yue" ? "zh-HK" : "en-US");
      // Calm, unhurried mobility cadence with subtle gender-aware pitch shaping when OS has only one voice
      u.rate = targetLang === "yue" ? 0.90 : 0.88;
      u.pitch = targetGender === "male" ? (matchedGender ? 0.94 : 0.84) : (matchedGender ? 0.98 : 1.04);
      u.volume = 1;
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
