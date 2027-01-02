import { effects, live, navigation, practice, replaceState, state, useDatabase } from "../../web/src/core/context.js";
import { parseDeepLink } from "../../web/src/core/deeplink.js";
import { openDatabase } from "../../web/src/core/db.js";
import { copy } from "../../web/src/core/dom.js";
import { rxLabel } from "../../web/src/core/i18n.js";
import { migrateV2 } from "../../web/src/core/model.js";
import { activeSession, canChooseSessions, finishMove, replayRound } from "../../web/src/core/session.js";
import {
  context, editPref, loadStore, logSets, record, refreshRecords, replaceSet, save, savePrefs, saveWelcome,
  sharedPrefs, undoRecords
} from "../../web/src/core/store.js";
import { buildLive, persist } from "../../web/src/core/store.js";
import { boot, applyPendingDeepLink, prepareDeepLink, refreshDurable } from "../../web/src/shell.js";
import { autoActions, nextPhase, playCompletion, syncAuto } from "../../web/src/ui/auto-session.js";
import { audio } from "../../web/src/io/audio.js";
import { closeSheet, sheet, sheetActions } from "../../web/src/ui/sheets.js";
import { startSwipe, swipeBuilder } from "../../web/src/ui/swipe-builder.js";
import { showWelcome } from "../../web/src/ui/welcome.js";
import { cancelTimers, playChime, playPrChime, startTimer, tickTimers } from "../../web/src/ui/timers.js";
import { metricEvents } from "../../web/src/views/lift/body.js";
import { liftChart, metricValue } from "../../web/src/views/lift/charts.js";
import { liftActions, liftView } from "../../web/src/views/lift/index.js";
import { liftPicker, platePreview, workoutStats } from "../../web/src/views/lift/log.js";
import { cardioPace, currentExercise, dayNames, groupFor, lift } from "../../web/src/views/lift/state.js";
import { cardioFields, liftDraft, readLiftField, strengthFields } from "../../web/src/views/lift/track.js";
import { moveRows, movesView } from "../../web/src/views/moves.js";
import { backLedger, benchmark, checkIn, phaseRail, pillars, progressView, trend } from "../../web/src/views/progress.js";
import {
  changeSetting, compareSemver, safetySheet, settingsActions, settingsView
} from "../../web/src/views/settings.js";
import { compactRx, todayActions, todayView } from "../../web/src/views/today.js";
import { stretchActions } from "../../web/src/views/stretch.js";

// Test-only entry point. Importing the shell wires real actions without starting boot().
export function initializeClient({commit,initial,realSheets,deferLive}) {
  const ui = {warnings:[],toasts:[],renders:0,undo:null};
  navigation.page = "Lift";
  effects.toast = (x,undo) => { ui.toasts.push(x); ui.undo = undo || null; };
  effects.showStorageWarning = x => ui.warnings.push(x);
  effects.render = () => ui.renders++;
  if (!realSheets) effects.sheet = (title,html) => { ui.sheet = {title,html}; };
  useDatabase({commit});
  replaceState({...migrateV2(),safetyAck:{version:1,mode:"full",ts:1},...initial});
  if (!deferLive) refreshRecords();
  return {
    startSwipe, swipeBuilder, replayRound, rollover:effects.rollover,
    audio, navigation, playCompletion, syncAuto, playChime, playPrChime, finishMove, rxLabel, practice,
    autoActions, get auto(){return practice.auto;}, nextPhase, compactRx, copy, get state(){return state;}, ui, save, savePrefs, editPref, sharedPrefs, record, logSets,
    parseDeepLink, prepareDeepLink, applyPendingDeepLink,
    boot, openDatabase, checkIn, progressView, movesView, moveRows, showWelcome, saveWelcome,
    useDb:useDatabase, loadStore, refreshDurable, canChooseSessions, todayActions, stretchActions, activeSession, context,
    document, readLiftField, benchmark, backLedger, pillars, phaseRail, trend,
    graph(points,range){lift.chartRange=range;return liftChart(points,"Max Weight","range");},
    saveRoutine(name){document.value=name;return liftActions.saveRoutine();},
    sessionFor(id,today){practice.selection=id;live.today=today;return activeSession();},
    get live(){return live;}, draft:()=>liftDraft(currentExercise()), get day(){return lift.date;},
    metricEvents, undoRecords, cardioFields, cardioPace, metricValue, strengthFields, replaceSet,
    liftPicker, platePreview, liftView, liftActions, todayView, refreshRecords, settingsView,
    changeSetting, sheet, sheetActions, settingsActions, safetySheet, startTimer, cancelTimers,
    tickTimers, groupFor, dayNames, workoutStats, closeSheet, compareSemver,
    // Exercise conflict recovery against historical snapshots entirely below the UI.
    async replaceSnapshot(snapshot) {
      const next=structuredClone(snapshot);
      delete next.replacedGen;
      delete next.restoreId;
      delete next.replacedAt;
      delete next.fallbackDirty;
      const derived=buildLive(next);
      await persist(next,next,true);
      replaceState(next,derived);
    },
    emit:msg=>window.__goodstretchUpdateEvent(msg)
  };
}
