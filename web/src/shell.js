import { db, effects, navigation, practice, replaceState, state } from "./core/context.js";
import { $, btn, dialog, esc, icon } from "./core/dom.js";
import { applyLang, dateLocale, t } from "./core/i18n.js";
import { uid, validSafetyAck } from "./core/model.js";
import { localDay, offsetDay, planToday } from "./core/rules.js";
import { activeSession, canChooseSessions, motion } from "./core/session.js";
import { context, enqueueWrite, loadStore, refreshRecords, savePrefs } from "./core/store.js";
import { nativeBridge } from "./io/native.js";
import { closeSheet, sheet, sheetActions } from "./ui/sheets.js";
import {
  clearVideo, hasArt, mountLocalMode, mountStages, pauseEmbeds, refreshFigure,
  selectFigure, stageActions
} from "./ui/stage.js";
import { cancelTimer, cancelTimers, reconcileTimerSession, slot, tickTimers } from "./ui/timers.js";
import { liftActions, liftView } from "./views/lift/index.js";
import { lift, openLift } from "./views/lift/state.js";
import { movesActions, movesView } from "./views/moves.js";
import { progressActions, progressView, scrollGrid } from "./views/progress.js";
import { openNextShare, safetySheet, setPendingImport, settingsActions, settingsSheet } from "./views/settings.js";
import { jumpMove, todayActions, todayView } from "./views/today.js";

let toastTimer, undo;
const views = {Today:todayView,Lift:liftView,Progress:progressView,Moves:movesView};
const actions = {
  ...stageActions,...sheetActions,...todayActions,...liftActions,...progressActions,...movesActions,...settingsActions,
  close:closeSheet,
  settings:settingsSheet,
  nav(name) {
    hideToast();
    closeSheet();
    if (name !== "Today") practice.matMode = false;
    lift.exercise = lift.editingSet = null;
    motion?.dispose();
    navigation.page = name;
    effects.render();
    window.scrollTo(0,0);
  },
  theme() {
    state.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    savePrefs("theme");
    applyTheme();
    if (dialog.open) settingsSheet();
  },
  undo() { const run = undo; hideToast(); return run?.(); }
};
function applyTheme() {
  const dark = state.theme === "dark" || (state.theme === "auto" && matchMedia("(prefers-color-scheme:dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $('meta[name="theme-color"]').content = dark ? "#13110e" : "#f3efe7";
  nativeBridge.setTheme(dark ? "dark" : "light");
  $("#shortcuts").innerHTML = (canChooseSessions() ? btn(icon("Play")+esc(t("Quick Routines")),"sessions") : "") + btn(icon("Theme")+esc(dark ? t("Bright") : t("Dark")),"theme");
}

function render() {
  selectFigure();
  clearVideo($("main"));
  applyLang();
  applyTheme();
  if (!validSafetyAck(state.safetyAck)) {
    $("main").innerHTML = "";
    if (!dialog.open || !$("#understandSafety")) safetySheet();
    return;
  }
  const tabs = mobile => Object.keys(views).map(key => btn((mobile ? `<span class="tabPill">${icon(key)}</span>` : icon(key))+esc(t(key)),"nav",key,"",key === navigation.page ? 'aria-current="page"' : "")).join("");
  $("#rail").innerHTML = tabs(false) + btn(icon("Settings")+esc(t("Settings")),"settings");
  $("#tabs").innerHTML = tabs(true);
  if (planToday(context())[0]?.id==="safety") {
    cancelTimers();
    practice.matMode = false;
    lift.exercise = lift.editingSet = null;
  } else {
    reconcileTimerSession();
  }
  const todaySess = navigation.page === "Today" ? activeSession() : null;
  if (!todaySess || todaySess.safety || todaySess.completedDay) practice.matMode = false;
  document.body.classList.toggle("matMode",navigation.page==="Today" && practice.matMode);
  $("header").hidden = (navigation.page==="Lift" && !!lift.exercise) || (navigation.page==="Today" && practice.matMode);
  $("header").innerHTML = `<h1>${esc(t(navigation.page))}</h1><span class="muted">${navigation.page==="Lift" ? "" : new Date().toLocaleDateString(dateLocale(),{weekday:"short",month:"short",day:"numeric"})}</span>`
    + btn(icon("Settings"),"settings","","gear",`aria-label="${esc(t("Settings"))}"`);
  $("main").innerHTML = views[navigation.page]();
  mountStages($("main"));
  if (navigation.page === "Progress") scrollGrid();
  tickTimers();
}

export function showStorageWarning(msg) {
  $("#warning").hidden = false;
  $("#warning").textContent = msg;
}

function hideToast() {
  $("#toast").hidden = true;
  clearTimeout(toastTimer);
  undo = null;
}

function toast(msg,callback) {
  hideToast();
  const host = dialog.open ? dialog : document.body;
  host.append($("#toast"));
  undo = callback;
  $("#toast").style.color = "";
  $("#toast").innerHTML = esc(msg) + (undo ? btn(esc(t("Undo")),"undo") : "");
  $("#toast").hidden = false;
  toastTimer = setTimeout(hideToast,callback ? 6500 : 3500);
}

function rollover() {
  if (state.lastDate === localDay()) return;
  if (!lift.exercise && lift.date === state.lastDate && !dialog.open) lift.date = localDay();
  if (state.workoutClock && !state.workoutClock.end) {
    const w = state.workoutClock;
    w.end = new Date(offsetDay(w.date,1)+"T00:00:00").getTime();
    savePrefs("workoutClock");
  }
  state.lastDate = localDay();
  refreshRecords();
  cancelTimer("timer");
  state.positions = {};
  practice.selection = null;
  navigation.selectedDate = localDay();
  savePrefs("lastDate","positions");
  effects.render();
}
document.addEventListener("click",async e => {
  const b = e.target.closest("[data-action]");
  if (!validSafetyAck(state?.safetyAck) && b?.dataset.action !== "setMode") return;
  if (!b || b.disabled || !Object.hasOwn(actions,b.dataset.action)) return;
  try { await actions[b.dataset.action](b.dataset.value,b); }
  catch (err) { if (err.name !== "AbortError") toast(err.message); }
});
document.addEventListener("keydown",e => {
  if (dialog.open || !validSafetyAck(state?.safetyAck) || e.target.matches("input,textarea,select")) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
    e.preventDefault(); actions.nav("Moves"); $("#search")?.focus(); return;
  }
  if (navigation.page !== "Today" || !$("#timer") || e.ctrlKey || e.metaKey) return;
  const key = e.key.toLowerCase();
  if (key === "arrowright" || key === "arrowleft") jumpMove(key === "arrowright" ? 1 : -1);
  if (key === " " && !e.target.matches("button")) { e.preventDefault(); $("#timer").click(); }
  if (key === "c" && !e.repeat) actions.done().catch(err => toast(err.message));
});
const tabKey = "goodstretch_v4";
let channel;
function notifyTabs() {
  try {
    if (channel) channel.postMessage(1);
    else localStorage.setItem(tabKey,uid());
  } catch {} // Storage may be disabled. The transaction guard is authoritative.
}

export async function refreshDurable() {
  const saved = await db.read();
  if (!saved) return;
  const restored = (saved.restoreGen ?? 0) !== state.restoreGen;
  const modeChanged = state.safetyAck?.mode !== saved.safetyAck?.mode;
  const priorPlan = planToday(context())[0];
  // Unrelated changes must not take over this tab's countdowns or unsaved inputs.
  if (!restored) {
    for (const key of ["rest","timer","drafts"]) saved[key] = state[key];
  }
  const previous = state;
  replaceState(saved);
  refreshRecords();
  if (previous.figure!==saved.figure) refreshFigure();
  const plan = planToday(context())[0], locked = plan.id === "safety";
  const resetGuidance = modeChanged || !!priorPlan.caution !== !!plan.caution ||
    (priorPlan.id !== plan.id && (!priorPlan.src || !plan.src));
  if (restored || locked || resetGuidance) {
    if (restored) {
      for (const name of ["timer","rest"]) if (previous[name]) nativeBridge.cancelTimer(slot(name),previous[name].gen);
      setPendingImport(null);
      hideToast();
    }
    if (restored || locked) cancelTimers();
    else cancelTimer("timer");
    closeSheet();
    lift.exercise = lift.editingSet = practice.selection = null;
  } else {
    reconcileTimerSession();
  }
  const changed = previous.events.length!==saved.events.length || previous.sets.length!==saved.sets.length ||
    previous.sportPacks?.ski!==saved.sportPacks?.ski || previous.sportPacks?.racket!==saved.sportPacks?.racket ||
    previous.theme!==saved.theme || previous.lang!==saved.lang || JSON.stringify(previous.safetyReport)!==JSON.stringify(saved.safetyReport);
  if (previous.lang!==saved.lang) applyLang();
  if (restored || resetGuidance || locked || changed && !lift.editingSet && !document.activeElement?.matches("input,textarea,select")) effects.render();
}

function watchTabs() {
  const reload = () => enqueueWrite(refreshDurable).catch(()=>{});
  try { channel = new BroadcastChannel(tabKey); channel.onmessage = reload; }
  catch { window.addEventListener("storage",e => { if (e.key===tabKey) reload(); }); }
  document.addEventListener("visibilitychange",async () => {
    if (document.hidden) { pauseEmbeds(); return; }
    await reload();
    rollover();
    tickTimers();
  });
}

function syncKbOpen() {
  const focused = !!document.activeElement?.matches("input:not([type=checkbox],[type=radio]),textarea,select");
  const vh = window.visualViewport?.height || window.innerHeight;
  document.body.classList.toggle("kbOpen",focused && vh < 520);
}
document.addEventListener("focusin",syncKbOpen);
document.addEventListener("focusout",() => setTimeout(syncKbOpen,40));
window.addEventListener("resize",syncKbOpen);
window.visualViewport?.addEventListener("resize",syncKbOpen);
export async function boot() {
  await loadStore();
  if (!validSafetyAck(state.safetyAck)) cancelTimer("timer");
  else reconcileTimerSession();
  watchTabs();
  rollover();
  effects.render();
  nativeBridge.confirmAppReady();
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change",applyTheme);
  openNextShare();
  if (location.protocol !== "file:" && !nativeBridge.isAndroid() && "serviceWorker" in navigator)
    navigator.serviceWorker.register("./sw.js").catch(() => showStorageWarning(t("Offline install unavailable")));
}
window.__goodstretchHandleBack = () => {
  if (dialog.open) { closeSheet(); return true; }
  const activeVid = $(".stageWrap[data-view=video]");
  if (activeVid) { mountLocalMode(activeVid,hasArt(activeVid.dataset.code,activeVid.dataset.mode) ? "form" : "motion"); return true; }
  if (navigation.page === "Today" && practice.matMode) { practice.matMode = false; effects.render(); return true; }
  if (navigation.page === "Lift" && lift.exercise) { openLift(); return true; }
  if (navigation.page !== "Today") { actions.nav("Today"); return true; }
  return false;
};

Object.assign(effects, {
  render, toast, showStorageWarning, sheet, openNextShare, navigate: actions.nav,
  refreshDurable, notifyTabs, rollover
});
