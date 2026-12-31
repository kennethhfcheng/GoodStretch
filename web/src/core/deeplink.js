import { DATA } from "./data.js";
import { SUPPORTED_LANGS } from "./i18n.js";
import { quickRoutines } from "./rules.js";

const ROUTINE_ALIASES = {
  "lower-back": "unwind",
  "lower-back-hip-unwind": "unwind",
  back: "unwind",
  "back-pain": "unwind",
  hip: "unwind",
  "hip-flexor": "unwind",
  desk: "posture",
  "desk-shoulder-reset": "posture",
  shoulder: "posture",
  neck: "posture",
  daily: "lb",
  "daily-mobility": "lb",
  "30-day": "lb",
  "30day": "lb",
  lb: "lb",
  gentle: "gentle",
  "gentle-day": "gentle",
  short: "gentle",
  "morning-full-body": "morning",
  "post-leg": "squat",
  "leg-day": "squat",
  "post-upper": "bench",
  "upper-body": "bench"
};

const TAB_MAP = {
  today: "Today",
  lift: "Lift",
  progress: "Progress",
  moves: "Moves",
  settings: "Settings"
};

const LANG_ALIASES = {
  en: "en",
  "en-us": "en",
  "en-gb": "en",
  "zh-hant": "zh-Hant",
  "zh-hk": "zh-Hant",
  "zh-tw": "zh-Hant",
  zh: "zh-Hant"
};

const hashParams = hash => new URLSearchParams(String(hash || "").replace(/^#/, ""));

export function clearDeepLink(url) {
  const hash = hashParams(url.hash);
  let changed = false;
  for (const key of ["lang","routine","move","tab"]) {
    url.searchParams.delete(key);
    if (hash.has(key)) { hash.delete(key); changed = true; }
  }
  if (changed) url.hash = hash.toString();
  return url;
}

export function parseDeepLink(search = "", hash = "") {
  const params = new URLSearchParams(search);
  for (const [key,value] of hashParams(hash)) if (!params.has(key)) params.set(key,value);
  const validRoutines = new Set(["lb", "gentle", ...quickRoutines.map(r => r.id)]);

  const rawLang = (params.get("lang") || "").trim().toLowerCase();
  const mappedLang = Object.hasOwn(LANG_ALIASES,rawLang) ? LANG_ALIASES[rawLang] : null;
  const lang = mappedLang && SUPPORTED_LANGS.includes(mappedLang) ? mappedLang : null;

  const rawRoutine = (params.get("routine") || "").trim().toLowerCase();
  const candidateRoutine = Object.hasOwn(ROUTINE_ALIASES,rawRoutine) ? ROUTINE_ALIASES[rawRoutine] : rawRoutine;
  const routine = validRoutines.has(candidateRoutine) ? candidateRoutine : null;

  const rawMove = (params.get("move") || "").trim().toUpperCase();
  const move = rawMove && Object.hasOwn(DATA.exercises, rawMove) ? rawMove : null;

  const rawTab = (params.get("tab") || "").trim().toLowerCase();
  const tab = Object.hasOwn(TAB_MAP,rawTab) ? TAB_MAP[rawTab] : null;

  if (!lang && !routine && !move && !tab) return null;
  return { lang, routine, move, tab };
}
