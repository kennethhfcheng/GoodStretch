import { effects, live, practice, state } from "../../core/context.js";
import { $ } from "../../core/dom.js";
import { liftExLabel, t } from "../../core/i18n.js";
import { uid } from "../../core/model.js";
import { localDay, planToday } from "../../core/rules.js";
import { context, logSets, replaceSet, savePrefs } from "../../core/store.js";
import { nativeBridge } from "../../io/native.js";
import { closeSheet } from "../../ui/sheets.js";
import { enableSound, playPrChime, startTimer } from "../../ui/timers.js";
import { currentExercise, daySets, decimal, groupFor, guardLift, lift } from "./state.js";
import { cardioFields, draftKey, liftDraft, strengthFields, timedEditor, updateMeter } from "./track.js";

let savingLift = false;
function nextSet(fields,ex,day = lift.date) {
  const ts = new Date().toISOString();
  const prior = daySets(day).at(-1);
  const last = prior?.order ?? prior?.ts;
  const order = typeof last==="string" && last>=ts ? last+":1" : ts;
  return {...fields,id:uid(),ts,order,date:day,exercise:ex.exercise,category:ex.category,tags:ex.tags};
}

async function saveTrack(remove=false,warmup) {
  if (savingLift) return;
  const ex = currentExercise(), key = draftKey(), d = liftDraft(ex);
  const old = lift.editingSet && daySets().find(s => s.id===lift.editingSet && s.exercise===ex.exercise);
  if ((lift.editingSet || remove) && !old) throw Error(t("Set has changed. Reopen the day."));
  const timed=timedEditor(ex,old);
  const fields = remove ? null : warmup || {...(timed ? cardioFields(d) : strengthFields(d)),notes:d.notes || ""};
  if (fields && !warmup) {
    if (!timed) Object.assign(fields,{warmup:!!d.warmup,type:d.warmup ? "W" : "working",rpe:+d.rpe || undefined,tag:d.tag || undefined});
    // replaceSet merges patches. Leave dimensions outside this editor untouched.
    if (old && timed) {
      delete fields.weightKg;
      delete fields.reps;
      if (!fields.distance && !old.distance) delete fields.distance;
      if (!fields.distanceUnit && !old.distanceUnit) delete fields.distanceUnit;
      if (!fields.seconds && !old.seconds) delete fields.seconds;
      if (fields.calories==null && old.calories==null) delete fields.calories;
    } else if (old) delete fields.seconds;
  }
  const prefs = {drafts:{...state.drafts}};
  if (!old && fields?.warmup) prefs.drafts[key] = {...d,prefill:false,warmup:false,rpe:null};
  else delete prefs.drafts[key]; // Edits have their own key, separate from the working draft.
  const fresh = !old && nextSet(fields,ex);
  const group = groupFor(ex.exercise), today = lift.date===localDay();
  if (fresh && today && (state.workoutClock?.date!==lift.date || state.workoutClock.end))
    prefs.workoutClock = {date:lift.date,start:Date.parse(fresh.ts)};
  if (fresh) enableSound();
  savingLift = true;
  try {
    if (remove) await logSets([],prefs,[old]);
    else if (old) await replaceSet(old,fields,prefs);
    else await logSets([fresh],prefs);
    const here = key===draftKey();
    if (here) lift.editingSet = null;
    const pr = fresh && live.trophies.get(fresh.id);
    nativeBridge.haptic(remove ? "delete" : pr ? "pr" : "save");
    practice.selection = null;
    if (fresh && planToday(context())[0].id!=="safety") {
      if (today) await startTimer("rest",fields.warmup ? (state.warmupRest ?? 30) : group.last ? ex.rest : 0);
      if (here && !fields.warmup && group.next) lift.exercise = group.next;
    }
    effects.render();
    if (fresh) $(`.trackList .editable[data-value="${fresh.id}"]`)?.classList.add("setPop");
    if (pr) {
      playPrChime();
      effects.toast(liftExLabel(ex.exercise)+" · "+pr+" PR");
      $("#toast").style.color = "#f5c84c";
    }
  } finally { savingLift = false; }
}

export const setActions = {
  logWarmup(value) {
    guardLift();
    const [weightKg,reps] = value.split(":").map(Number);
    closeSheet();
    return saveTrack(false,{weightKg,reps,warmup:true,type:"W",seconds:0});
  },

  step(value,button) {
    if (button?.repeated) { button.repeated=false; return; }
    const [key,dir] = value.split(":"), ex = currentExercise(), d = liftDraft(ex);
    const step = key==="reps" ? 1 : ex.increment || state.weightStep || 2.5;
    d.prefill = false;
    d[key] = Math.max(0,+((decimal(d[key]) || 0)+dir*step).toFixed(4));
    if (key==="weight") { delete d.originalKg; updateMeter(d); }
    savePrefs("drafts");
    const input = $(`[data-lift="${key}"]`);
    if (input) input.value = d[key];
    nativeBridge.haptic("tick");
  },
  warmup(tag) {
    const d = liftDraft(currentExercise());
    d.prefill = false;
    d.warmup=!tag && !d.warmup;
    d.tag=tag && tag!==d.tag ? tag : null;
    savePrefs("drafts"); effects.render();
  },
  clearSet() {
    const d = liftDraft(currentExercise());
    Object.assign(d,{prefill:false,weight:"",originalKg:null,reps:"",time:"",distance:"",calories:"",warmup:false,notes:"",rpe:null,tag:null});
    savePrefs("drafts"); effects.render();
  },
  editSet(id) {
    guardLift();
    if (savingLift) return;
    lift.editingSet = lift.editingSet===id ? null : id;
    effects.render(); window.scrollTo?.(0,0);
    document.querySelector("main").scrollTop = 0;
  },
  commitSet() { guardLift(); return saveTrack(); },
  deleteSet() { guardLift(); return saveTrack(true); },
};
