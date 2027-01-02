import { detectInstallHint } from "./core/browser.js";
import { db, effects, navigation, practice, replaceState, state } from "./core/context.js";
import { clearDeepLink, parseDeepLink } from "./core/deeplink.js";
import { $, btn, dialog, esc, icon } from "./core/dom.js";
import { applyLang, t } from "./core/i18n.js";
import { uid, validSafetyAck } from "./core/model.js";
import { flexionSensitive, localDay, offsetDay, planToday } from "./core/rules.js";
import { activeSession, canChooseSessions, clearReplayRounds, motion, reconcileRoutine } from "./core/session.js";
import { context, enqueueWrite, loadStore, refreshRecords, savePrefs, sharedPrefs } from "./core/store.js";
import { voice } from "./io/voice.js";
import { nativeBridge } from "./io/native.js";
import { closeSheet, dismissSheet, sheet, sheetActions, swipeClosedAt } from "./ui/sheets.js";
import { swipeBuilder } from "./ui/swipe-builder.js";
import { showWelcome, welcomeActions } from "./ui/welcome.js";
import {
  clearVideo, mountLocalMode, pauseEmbeds, refreshFigure,
  renderMain, selectFigure, stageActions
} from "./ui/stage.js";
import { cancelNativeTimers, cancelTimer, cancelTimers, reconcileTimerSession, tickTimers } from "./ui/timers.js";
import { liftActions, liftView } from "./views/lift/index.js";
import { lift, openLift } from "./views/lift/state.js";
import { movesActions, movesView } from "./views/moves.js";
import { progressActions, progressView, scrollGrid } from "./views/progress.js";
import { autoActions, cancelAutoLaunch, pauseAuto, pendingOrder, reconcileAuto, stopAuto, syncAuto, syncMusic } from "./ui/auto-session.js";
import { safetySheet, settingsActions, settingsView } from "./views/settings.js";
import { jumpMove, todayActions, todayView } from "./views/today.js";
import { routineLink, stretchActions } from "./views/stretch.js";

let toastTimer, undo, browserHintDismissed = false, installHintDismissed = false, deferredInstallPrompt = null;
const browserHintKey = "goodstretch_hide_browser_hint";
const installHintKey = "goodstretch_hide_install_hint";
function isBrowserHintDismissed() {
  if (browserHintDismissed) return true;
  try { return sessionStorage.getItem(browserHintKey) === "1"; }
  catch { return false; }
}
function isInstallHintDismissed() {
  if (installHintDismissed) return true;
  try { return localStorage.getItem(installHintKey) === "1" || sessionStorage.getItem(installHintKey) === "1"; }
  catch { return false; }
}
function renderBrowserHint() {
  const el = $("#browserHint");
  if (!el) return;
  const standalone = matchMedia("(display-mode:standalone)").matches || !!navigator.standalone;
  const hint = detectInstallHint({
    isAndroidApp: nativeBridge.isAndroid(),
    standalone,
    dismissedInApp: isBrowserHintDismissed(),
    dismissedInstall: isInstallHintDismissed(),
    canPromptInstall: !!deferredInstallPrompt
  });
  if (!hint) {
    el.hidden = true;
    el.innerHTML = "";
    return;
  }
  let msg, cta = "", dismissAction = "dismissInstallHint";
  if (hint.kind === "inapp") {
    dismissAction = "dismissBrowserHint";
    msg = hint.browser === "Safari"
      ? t("In-app browser · Tap ⋯ → Open in Safari to install and keep your progress.")
      : t("In-app browser · Tap ⋯ → Open in Chrome to install and keep your progress.");
  } else if (hint.kind === "prompt") {
    msg = t("Install GoodStretch for offline use.");
    cta = btn(esc(t("Install")),"installPwa","","primary");
  } else {
    msg = hint.safari
      ? t("Install on iPhone · Tap Share → Add to Home Screen for full-screen mode and lasting storage.")
      : t("Install on iPhone · Tap Share → Add to Home Screen (or open in Safari) to keep your progress.");
  }
  el.innerHTML = `<span>${esc(msg)}</span><span class="hintActions">${cta}${btn("×",dismissAction,"","ghost hintClose",`aria-label="${esc(t("Dismiss"))}"`)}</span>`;
  el.hidden = false;
}
window.addEventListener("beforeinstallprompt",e => {
  e.preventDefault();
  deferredInstallPrompt = e;
  renderBrowserHint();
});
window.addEventListener("appinstalled",() => {
  deferredInstallPrompt = null;
  renderBrowserHint();
  toast(t("GoodStretch installed"));
});
const views = {Today:todayView,Lift:liftView,Progress:progressView,Moves:movesView,Settings:settingsView};
const actions = {
  ...stretchActions,
  swipeBuilder,
  ...autoActions,...stageActions,...sheetActions,...welcomeActions,...todayActions,...liftActions,...progressActions,...movesActions,...settingsActions,
  close:closeSheet,
  dismissBrowserHint() {
    browserHintDismissed = true;
    try { sessionStorage.setItem(browserHintKey,"1"); } catch {}
    renderBrowserHint();
  },
  dismissInstallHint() {
    installHintDismissed = true;
    try { localStorage.setItem(installHintKey,"1"); } catch { try { sessionStorage.setItem(installHintKey,"1"); } catch {} }
    renderBrowserHint();
  },
  async installPwa() {
    const promptEvent = deferredInstallPrompt;
    if (!promptEvent) return;
    deferredInstallPrompt = null;
    try {
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      if (choice?.outcome === "accepted") toast(t("GoodStretch installed"));
    } catch {}
    renderBrowserHint();
  },
  settings() { actions.nav("Settings"); },
  nav(name) {
    hideToast();
    closeSheet();
    stopAuto();
    navigation.about = null;
    lift.exercise = lift.editingSet = null;
    motion?.dispose();
    const changed = navigation.page !== name;
    navigation.page = name;
    effects.render();
    const view = changed && $("main > *");
    if (view && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      view.classList.add("viewEnter");
      view.addEventListener("animationend",()=>view.classList.remove("viewEnter"),{once:true});
    }
    window.scrollTo(0,0);
  },
  theme(value) {
    if (!["light","dark","auto"].includes(value)) return;
    state.theme = value;
    savePrefs("theme");
    applyTheme();
    for (const b of document.querySelectorAll('[data-action="theme"]')) b.setAttribute("aria-pressed",b.dataset.value===value);
  },
  undo() { const run = undo; hideToast(); return run?.(); }
};
function applyTheme() {
  const dark = state.theme === "dark" || (state.theme === "auto" && matchMedia("(prefers-color-scheme:dark)").matches);
  const root = document.documentElement;
  const changed = root.dataset.theme !== (dark ? "dark" : "light");
  root.dataset.theme = dark ? "dark" : "light";
  if (changed) refreshFigure();
  $('meta[name="theme-color"]').content = dark ? "#0E1116" : "#F4F6F9";
  nativeBridge.setTheme(dark ? "dark" : "light");
  $("#shortcuts").innerHTML = canChooseSessions() && navigation.page!=="Today" ? btn(icon("Play")+esc(t("Quick Routines")),"sessions") : "";
}

function render() {
  selectFigure();
  applyLang();
  applyTheme();
  renderBrowserHint();
  if (!validSafetyAck(state.safetyAck)) {
    clearVideo($("main"));
    $("main").innerHTML = "";
    if (!dialog.open || !$("#understandSafety")) safetySheet();
    return;
  }
  const tabs = mobile => Object.keys(views).map(key => btn((mobile ? `<span class="tabPill">${icon(key)}</span><span class="tabLabel">${esc(t(key))}</span>` : icon(key)+esc(t(key))),"nav",key,"",key === navigation.page ? 'aria-current="page"' : "")).join("");
  $("#rail").innerHTML = tabs(false);
  $("#tabs").innerHTML = tabs(true);
  if (planToday(context())[0]?.id==="safety") {
    cancelTimers();
    stopAuto();
    lift.exercise = lift.editingSet = null;
  } else reconcileTimerSession();
  reconcileAuto();
  document.body.classList.toggle("autoMode",!!practice.auto);
  renderMain($("main"),views[navigation.page]());
  const strip = $(".segments");
  if (strip && strip.scrollWidth>strip.clientWidth) {
    const current = $(".current",strip);
    if (current) strip.scrollLeft = current.offsetLeft+(current.offsetWidth-strip.clientWidth)/2;
  }
  if (navigation.page === "Progress") scrollGrid();
  tickTimers();
  syncAuto();
  warmRoutine();
  if (location.hash) queueMicrotask(routineLink);
}

function warmRoutine() {
  if (!navigator.serviceWorker?.controller || !validSafetyAck(state.safetyAck)) return;
  const session = activeSession();
  const ids = pendingOrder(session).map(i => session.moves[i].id).filter(id=>!id.startsWith("custom:"));
  voice.warm(ids,state.zenMusic !== false);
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
  clearReplayRounds();
  if (!lift.exercise && lift.date === state.lastDate && !dialog.open) lift.date = localDay();
  if (state.workoutClock && !state.workoutClock.end) {
    const w = state.workoutClock;
    w.end = new Date(offsetDay(w.date,1)+"T00:00:00").getTime();
    savePrefs("workoutClock");
  }
  stopAuto();
  practice.missing=false;
  practice.completed = null;
  state.lastDate = localDay();
  refreshRecords();
  cancelTimer("timer");
  state.positions = {};
  state.swipeSession = null;
  if (dialog.open && $(".swipeBuilder",dialog)) closeSheet();
  practice.selection = null;
  navigation.selectedDate = localDay();
  savePrefs("lastDate","positions","swipeSession");
  effects.render();
}
const SWIPE_NAV_GUARD = 500;
document.addEventListener("click",async e => {
  const b = e.target.closest("[data-action]");
  if (!validSafetyAck(state?.safetyAck) && !["setMode","welcomeLang","dismissBrowserHint","dismissInstallHint","installPwa"].includes(b?.dataset.action)) return;
  if (!b || b.disabled || !Object.hasOwn(actions,b.dataset.action)) return;
  if (b.dataset.action==="nav" && (e.detail || e.pointerType==="touch") && b.closest("#tabs") && performance.now()-swipeClosedAt<SWIPE_NAV_GUARD) return;
  try { await actions[b.dataset.action](b.dataset.value,b); }
  catch (err) { if (err.name !== "AbortError") toast(t(err.message)); }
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
  if (key === "c" && !e.repeat) actions.done($('[data-action="done"]')?.dataset.value).catch(err => toast(t(err.message)));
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
  const priorFlexion = flexionSensitive(context());
  // Unrelated changes must not take over this tab's countdowns or unsaved inputs.
  if (!restored) {
    for (const key of ["rest","timer","drafts"]) saved[key] = state[key];
  }
  const previous = state;
  const changedJSON = key => JSON.stringify(previous[key])!==JSON.stringify(saved[key]);
  const newDay = previous.lastDate && saved.lastDate && previous.lastDate!==saved.lastDate;
  if (newDay) {
    clearReplayRounds();
    practice.completed = practice.selection = null;
    stopAuto();
    cancelTimer("timer");
    saved.timer = null;
    if (dialog.open && $(".swipeBuilder",dialog)) closeSheet();
  }
  const sessions = new Set(previous.events.filter(e=>e.k==="session").map(e=>e.id));
  if (newDay || changedJSON("swipeSession") ||
      saved.events.some(e=>e.k==="session" && !sessions.has(e.id))) hideToast();
  replaceState(saved);
  refreshRecords();
  if (dialog.open && $("#dailyWelcome") && state.lastWelcomeDate===localDay()) closeSheet();
  if (previous.figure!==saved.figure) refreshFigure();
  const plan = planToday(context())[0], locked = plan.id === "safety";
  const removed = reconcileRoutine();
  const resetGuidance = modeChanged || !!priorPlan.caution !== !!plan.caution ||
    (priorPlan.id !== plan.id && (!priorPlan.src || !plan.src));
  let swipeCleared = false;
  if (restored || locked || resetGuidance) {
    if (restored) practice.missing=false;
    if (locked || resetGuidance) state.swipeSession = null;
    stopAuto();
    practice.completed = null;
    if (restored) {
      clearReplayRounds();
      cancelNativeTimers(previous);
      hideToast();
    }
    if (restored || locked) cancelTimers();
    else cancelTimer("timer");
    closeSheet();
    lift.exercise = lift.editingSet = practice.selection = null;
  } else {
    // A different routine in another tab must not take over local playback.
    if (practice.selection==="swipe") {
      swipeCleared = saved.swipeSession===null;
      if (swipeCleared) practice.selection = null;
      else state.swipeSession = previous.swipeSession;
    }
    reconcileTimerSession();
    if (dialog.open && $('[data-action="template"]',dialog) &&
        changedJSON("routines")) {
      const input = $("#routineName",dialog), name = input?.value;
      const focused = input && document.activeElement === input;
      liftActions.routines();
      const next = $("#routineName",dialog);
      if (next && name) next.value = name;
      if (focused) next?.focus();
    }
    if (dialog.open && $(".swipeBuilder",dialog) && priorFlexion !== flexionSensitive(context())) closeSheet();
  }
  const musicChanged = previous.zenMusic!==saved.zenMusic;
  if (musicChanged) syncMusic();
  const voiceChanged = ["voiceGuidance","voiceLang","voiceGender","lang"].some(key=>previous[key]!==saved[key]);
  const prefsChanged = sharedPrefs.some(changedJSON);
  if (prefsChanged && dialog.open && $('[data-action="buildStretch"]',dialog)) sheetActions.sessions();
  if (voiceChanged) voice.stop();
  const changed = newDay || prefsChanged || swipeCleared || musicChanged || voiceChanged || previous.sensitivity!==saved.sensitivity ||
    previous.events.length!==saved.events.length || previous.sets.length!==saved.sets.length ||
    previous.sportPacks?.ski!==saved.sportPacks?.ski || previous.sportPacks?.racket!==saved.sportPacks?.racket ||
    previous.theme!==saved.theme || previous.limitDecision?.choice!==saved.limitDecision?.choice || changedJSON("safetyReport");
  if (previous.lang!==saved.lang) applyLang();
  if (previous.theme!==saved.theme) applyTheme();
  if (removed || restored || resetGuidance || locked || changed && !lift.editingSet && !document.activeElement?.matches("input,textarea,select")) effects.render();
}

function watchTabs() {
  const reload = () => enqueueWrite(refreshDurable).catch(()=>{});
  try { channel = new BroadcastChannel(tabKey); channel.onmessage = reload; }
  catch { window.addEventListener("storage",e => { if (e.key===tabKey) reload(); }); }
  document.addEventListener("visibilitychange",async () => {
    if (document.hidden) { pauseEmbeds(); return; }
    await reload();
    rollover();
    showWelcome();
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
export let bootStage = "init";
let pendingDeepLink = null;

export function prepareDeepLink(search = location?.search || "", hash = location?.hash || "") {
  const intent = parseDeepLink(search, hash);
  if (!intent) {
    pendingDeepLink = null;
    return null;
  }
  if (intent.lang && state.lang !== intent.lang) {
    state.lang = intent.lang;
    savePrefs("lang");
    applyLang();
  }
  pendingDeepLink = (intent.routine || intent.move || intent.tab)
    ? { routine: intent.routine, move: intent.move, tab: intent.tab }
    : null;
  if (location.protocol !== "file:") {
    try {
      const url = new URL(location.href);
      // Shared routines use the same fragment key as catalog shortcuts.
      // Leave their opaque payload for routineLink after the welcome check.
      const shared = /^#routine=[\w-]+$/.test(url.hash) && !parseDeepLink("",url.hash)?.routine;
      clearDeepLink(url);
      if (shared) url.hash = location.hash;
      window.history.replaceState(window.history.state,"",url.href);
    } catch {} // Some embedded browsers disallow history changes.
  }
  return intent;
}

export function applyPendingDeepLink() {
  if (!pendingDeepLink || !validSafetyAck(state.safetyAck)) return false;
  const intent = pendingDeepLink;
  pendingDeepLink = null;
  const guidedAllowed = state.safetyAck.mode !== "tracking_only" && canChooseSessions();
  if (intent.move) {
    if (!guidedAllowed) return false;
    navigation.page = "Moves";
    effects.render();
    movesActions.detail(intent.move);
    return true;
  }
  if (intent.routine) {
    if (!guidedAllowed) return false;
    practice.completed = null;
    practice.selection = intent.routine === "lb" ? null : intent.routine;
    practice.activeSide = "L";
    cancelTimer("timer");
    navigation.page = "Today";
    effects.render();
    return true;
  }
  if (intent.tab) {
    actions.nav(intent.tab);
    return true;
  }
  return false;
}

export async function boot() {
  bootStage = "loadStore";
  await loadStore();
  bootStage = "reconcile";
  if (!validSafetyAck(state.safetyAck)) cancelTimer("timer");
  else reconcileTimerSession();
  watchTabs();
  rollover();
  const linkIntent = prepareDeepLink();
  bootStage = "render";
  const deepLinkApplied = applyPendingDeepLink();
  if (!deepLinkApplied) effects.render();
  bootStage = "welcome";
  window.addEventListener("hashchange",routineLink);
  dialog.addEventListener("close",routineLink);
  if (!(deepLinkApplied && (linkIntent?.routine || linkIntent?.move))) showWelcome();
  routineLink();
  bootStage = "ready";
  nativeBridge.confirmAppReady();
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change",applyTheme);
  if (location.protocol !== "file:" && !nativeBridge.isAndroid() && "serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("controllerchange",warmRoutine);
    window.addEventListener("online",warmRoutine);
    navigator.serviceWorker.register("./sw.js").catch(() => showStorageWarning(t("Offline install unavailable")));
  }
}
window.__goodstretchHandleBack = () => {
  const activeVid = $(".stageWrap[data-view=video]",dialog.open ? dialog : $("main"));
  if (activeVid && !practice.auto) { mountLocalMode(activeVid); return true; }
  if (dialog.open) { dismissSheet(); return true; }
  if (navigation.about) { actions.nav("Settings"); return true; }
  if (practice.auto) { actions.exitAuto(); return true; }
  if (navigation.page === "Lift" && lift.exercise) { openLift(); return true; }
  if (navigation.page !== "Today") { actions.nav("Today"); return true; }
  return false;
};

Object.assign(effects, {
  cancelGuidance() { stopAuto(); cancelTimer("timer"); },
  render, toast, hideToast, showStorageWarning, sheet, pauseAuto, cancelAutoLaunch, navigate: actions.nav,
  refreshDurable, notifyTabs, rollover, applyPendingDeepLink
});
