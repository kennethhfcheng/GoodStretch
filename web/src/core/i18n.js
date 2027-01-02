import { state } from "./context.js";
import { DATA } from "./data.js";
import { formatShortDate } from "./lift-tools.js";

export const LANGUAGES = [
  {code:"en",label:"English"},
  {code:"zh-Hant",label:"繁體中文"}
];
export const SUPPORTED_LANGS = LANGUAGES.map(l => l.code);
export function currentLang() {
  return SUPPORTED_LANGS.includes(state?.lang) ? state.lang : "en";
}

export function dateLocale() {
  return currentLang() === "zh-Hant" ? "zh-Hant" : "en";
}

export function localePack() {
  const host = typeof window !== "undefined" ? window : globalThis;
  return host.GOODSTRETCH_LOCALES?.[currentLang()] || null;
}

export function t(key,vars) {
  const str = localePack()?.strings?.[key] ?? key;
  return vars ? str.replace(/\{(\w+)\}/g,(_,k) => vars[k] ?? "") : str;
}

export function tKey(key,fallback,vars) {
  const str = localePack()?.strings?.[key] ?? fallback;
  return vars ? str.replace(/\{(\w+)\}/g,(_,k) => vars[k] ?? "") : str;
}

function hudLabel(raw) {
  return localePack()?.hud?.[raw] || raw;
}

export function countLabel(n,noun) {
  const tpl = localePack()?.counts?.[noun];
  if (tpl) return tpl.replace("{n}",n);
  return n+" "+noun+(n === 1 ? "" : "s");
}

export function exField(ex,field) {
  if (!ex) return "";
  const tr = localePack()?.exercises?.[ex.id];
  if (tr && Object.hasOwn(tr,field) && tr[field] != null) return tr[field];
  return ex[field];
}

export function exName(id) {
  const ex = DATA.exercises[id];
  return ex ? exField(ex,"shortName") || exField(ex,"name") : id;
}

export function exSwap(ex,sensitivity) {
  if (!ex || sensitivity === "standard" || !ex.swaps || !Object.hasOwn(ex.swaps,sensitivity)) return "";
  const tr = localePack()?.exercises?.[ex.id]?.swaps;
  if (tr && Object.hasOwn(tr,sensitivity)) return tr[sensitivity];
  return ex.swaps[sensitivity];
}

export function routineField(r,field) {
  if (!r) return "";
  const id = typeof r === "string" ? r : r.id;
  const tr = localePack()?.quickRoutines?.[id];
  if (tr && tr[field]) return tr[field];
  return typeof r === "string" ? (DATA.quickRoutines.find(x => x.id === r)?.[field] || "") : (r[field] || "");
}

export function habitField(h,field) {
  if (!h) return "";
  const tr = localePack()?.habits?.[h.id];
  if (tr && tr[field]) return tr[field];
  return h[field] || "";
}

export function skiPhaseLabel(phase) {
  return localePack()?.skiPhases?.[phase.id]?.label || phase.label;
}

export function cardTitle(card) {
  if (!card) return "";
  if (card.src==="custom") return card.title;
  if (card.id==="swipe") return t("Swipe Routine · ~{minutes} min",card);
  if (card.id === "lb-done") {
    const day = card.replayDay ?? card.completedDay ?? (card.title?.match(/\d+/)?.[0] || state?.currentDay || 1);
    return card.completed ? t("Day {n} ✓",{n:day}) : t("Day {n} · Replay",{n:day});
  }
  if (card.caution) return t("Optional Shorter Routine");
  if (card.id === "lb") {
    const day = card.title?.match(/Day (\d+)/)?.[1] || state?.currentDay || 1;
    return t("Daily Mobility · Day {n}",{n:day}) + (card.gentle ? " · " + t("Gentle") : "");
  }
  if (card.id === "ski") {
    const short = localePack()?.skiPhases?.[card.phase]?.short || ({phase1:"Tendon",phase2:"Carve",apres:"Après"})[card.phase] || "";
    return t("Ski Prep · {phase}",{phase:short});
  }
  if (card.id === "tennis") return t("Racket Sports Recovery");
  if (card.id === "gentle" || (card.src === "lb" && card.gentle && !card.id)) return t("Gentle Day · ~8 min");
  const rt = routineField(card.id,"title");
  if (rt) return rt;
  return t(card.title || "");
}

export function liftExLabel(name) {
  return localePack()?.seedExercises?.[name] || name;
}

export function routineNameLabel(name) {
  return localePack()?.defaultRoutines?.[name] || name;
}

export function muscleLabel(cat) {
  return localePack()?.muscles?.[cat] || cat || "";
}

export function unitLabel(u) {
  return localePack()?.units?.[u] || u;
}

export function metricName(metric) {
  return localePack()?.metrics?.[metric] || metric;
}

export function shortDateLabel(iso) {
  const formatted = formatShortDate(iso);
  if (!formatted) return "";
  if (currentLang() === "zh-Hant") {
    const day = String(iso).slice(0,10);
    return Number(day.slice(5,7))+"月"+Number(day.slice(8))+"日";
  }
  return formatted;
}

export function rxLabel(rx) {
  const s = String(rx ?? "");
  const exact = localePack()?.rx?.[s];
  if (exact) return exact;
  if (currentLang() !== "en") {
    const side = /\/side/i.test(s);
    const sec = s.match(/^(\d+) × (\d+)s(?:\/side)?$/);
    if (sec) return t(side ? "{sets} × {n}s/side" : "{sets} × {n}s",{sets:sec[1],n:sec[2]});
    const rep = s.match(/^1 × (\d+) reps(?:\/side)?$/);
    if (rep) return t(side ? "1 × {n} reps/side" : "1 × {n} reps",{n:rep[1]});
  }
  return s;
}

export function applyLang() {
  const lang = currentLang();
  if (typeof document !== "undefined") {
    if (document.documentElement) document.documentElement.lang = lang;
    if ("title" in document) document.title = t("GoodStretch · Stretching & Mobility");
    const rail = document.querySelector("#rail");
    if (rail?.setAttribute) rail.setAttribute("aria-label",t("Workspace"));
    const tabs = document.querySelector("#tabs");
    if (tabs?.setAttribute) tabs.setAttribute("aria-label",t("Tabs"));
  }
}
if (typeof window !== "undefined") {
  window.__goodstretchT = t;
  window.__goodstretchHud = hudLabel;
}
