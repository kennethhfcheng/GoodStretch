import { effects, live, navigation, practice, replaceState, state, useDatabase } from "../../web/src/core/context.js";
import { openDatabase } from "../../web/src/core/db.js";
import { copy } from "../../web/src/core/dom.js";
import { migrateV2 } from "../../web/src/core/model.js";
import { activeSession, canChooseSessions } from "../../web/src/core/session.js";
import {
  context, loadStore, logSets, record, refreshRecords, replaceSet, save, savePrefs,
  undoRecords
} from "../../web/src/core/store.js";
import { validateBackup } from "../../web/src/io/backup.js";
import { refreshDurable } from "../../web/src/shell.js";
import { closeSheet, sheetActions } from "../../web/src/ui/sheets.js";
import { cancelTimers, startTimer, tickTimers } from "../../web/src/ui/timers.js";
import { metricEvents } from "../../web/src/views/lift/body.js";
import { liftChart, metricValue } from "../../web/src/views/lift/charts.js";
import { liftActions, liftView } from "../../web/src/views/lift/index.js";
import { liftPicker, workoutStats } from "../../web/src/views/lift/log.js";
import { cardioPace, currentExercise, dayNames, groupFor, lift } from "../../web/src/views/lift/state.js";
import { cardioFields, liftDraft, readLiftField, strengthFields } from "../../web/src/views/lift/track.js";
import { moveRows, movesView } from "../../web/src/views/moves.js";
import { backLedger, benchmark, checkIn, phaseRail, pillars, progressView, trend } from "../../web/src/views/progress.js";
import {
  backupJSON, changeSetting, compareSemver, download, openNextShare, previewBackup,
  previewCSV, safetySheet, setPendingImport, settingsActions, settingsSheet
} from "../../web/src/views/settings.js";
import { compactRx, todayActions, todayView } from "../../web/src/views/today.js";

// Test-only entry point. Importing the shell wires real actions without starting boot().
export function initializeClient({commit,initial,realSheets,deferLive}) {
  const ui = {warnings:[],toasts:[],renders:0};
  navigation.page = "Lift";
  effects.toast = x => ui.toasts.push(x);
  effects.showStorageWarning = x => ui.warnings.push(x);
  effects.render = () => ui.renders++;
  if (!realSheets) effects.sheet = (title,html) => { ui.sheet = {title,html}; };
  useDatabase({commit});
  replaceState({...migrateV2(),safetyAck:{version:1,mode:"full",ts:1},...initial});
  if (!deferLive) refreshRecords();
  return {
    compactRx, copy, get state(){return state;}, ui, save, savePrefs, record, logSets,
    openDatabase, validateBackup, checkIn, progressView, movesView, moveRows,
    useDb:useDatabase, loadStore, refreshDurable, canChooseSessions, todayActions, context,
    document, readLiftField, benchmark, backLedger, pillars, phaseRail, trend,
    graph(points,range){lift.chartRange=range;return liftChart(points,"Max Weight","range");},
    saveRoutine(name){document.value=name;return liftActions.saveRoutine();},
    sessionFor(id,today){practice.selection=id;live.today=today;return activeSession();},
    get live(){return live;}, draft:()=>liftDraft(currentExercise()), get day(){return lift.date;},
    metricEvents, undoRecords, cardioFields, cardioPace, metricValue, strengthFields, replaceSet,
    liftPicker, liftView, liftActions, todayView, refreshRecords, previewCSV, download, settingsSheet,
    changeSetting, sheetActions, settingsActions, backupJSON, previewBackup,
    receive:window.__goodstretchReceiveFitNotesBackup, safetySheet, startTimer, cancelTimers,
    tickTimers, groupFor, dayNames, workoutStats,
    restore(s){setPendingImport(s);return settingsActions.restore();},
    initLive(){refreshRecords();openNextShare();},
    receiveShare:text=>window.__goodstretchReceiveSharedText(text),
    commitImport:()=>settingsActions.commitImport(), closeSheet, compareSemver,
    emit:msg=>window.__goodstretchUpdateEvent(msg)
  };
}
