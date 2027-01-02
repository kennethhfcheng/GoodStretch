import { validRoutine } from "../../core/backup.js";
import { effects, live, practice, state } from "../../core/context.js";
import { $, btn, dialog, esc, icon } from "../../core/dom.js";
import { countLabel, liftExLabel, muscleLabel, routineNameLabel, t, tKey, unitLabel } from "../../core/i18n.js";
import { uid } from "../../core/model.js";
import { liftTags, localDay } from "../../core/rules.js";
import { editPref, logSets } from "../../core/store.js";
import { setLine } from "./log.js";
import {
  arrange, currentExercise, dayNames, daySets, decimal, defaultRoutines, groupFor,
  guardLift, lift, liftLibrary, muscles, openLift, options, pairs, queueNames,
  units
} from "./state.js";

const validRoutines = list => Array.isArray(list) ? list.filter(validRoutine) : [];
const routineList = () => [...defaultRoutines,...validRoutines(state.routines)];

export function copySheet(day) {
  const dates = [...new Set(live.sets.map(s => s.date).filter(d => d<localDay() && d!==lift.date))].reverse();
  if (!dates.length) return effects.sheet(t("Copy Workout"),`<p>${esc(t("No other past workouts yet"))}</p>`);
  day ||= dates[0];
  const names = [...new Set(daySets(day).map(s => s.exercise))];
  effects.sheet(t("Copy Workout"),`<label>${esc(t("From"))}<select id="copyDate">${options(dates,day)}</select></label><p>${esc(t("To {date}",{date:lift.date}))}</p>`+
    names.map((name,i) => `<fieldset><legend><label><input type="checkbox" data-copy="${i}" checked> ${esc(liftExLabel(name))}</label></legend>`+
      daySets(day).filter(s => s.exercise===name).map((s,j) => `<label class="copyRow"><input name="copySet" type="checkbox" value="${esc(s.id)}" checked>${setLine(s,j)}</label>`).join("")+"</fieldset>").join("")+
      btn(esc(t("Copy selected sets")),"copySelected","","primary wide"));
}

export function customSheet(ex) {
  effects.sheet(ex ? t("Edit exercise") : t("Custom exercise"),(ex ? `<b>${esc(liftExLabel(ex.exercise))}</b>` :
    `<label>${esc(t("Name"))}<input id="customName" maxlength="80"></label><label>${esc(t("Category"))}<select id="customCategory">${options(Object.keys(muscles),"Legs",muscleLabel)}</select></label>
    <label>${esc(t("Type"))}<select id="customType">${options(["Strength","Cardio"],undefined,muscleLabel)}</select></label>`)+
    `<div class="two"><label>${esc(t("Rest seconds"))}<input id="customRest" type="number" value="${esc(ex?.rest ?? 90)}"></label>
    <label>${esc(t("Increment ({unit})",{unit:unitLabel(units())}))}<input id="customStep" inputmode="decimal" placeholder="${esc(state.weightStep || 2.5)}" value="${esc(ex?.increment)}"></label></div>
    <b>${esc(t("Recovery tags"))}</b><div class="row wrap">${["axial","squat","hinge","bench","rotational"].map(tag =>
      `<label><input type="checkbox" name="tag" value="${tag}" ${ex?.tags?.includes(tag) ? "checked" : ""}> ${esc(tKey("tag."+tag,tag))}</label>`).join("")}</div>`+
    btn(esc(ex ? t("Save changes") : t("Add exercise")),"saveCustom",ex?.exercise || "","primary wide"));
}

export const routineActions = {
  custom() { customSheet(); },
  saveCustom(name) {
    guardLift();
    const exercise = name || $("#customName").value.trim(), rest = +$("#customRest").value;
    const increment = $("#customStep").value ? decimal($("#customStep").value) : null;
    if (["__proto__","constructor","prototype"].includes(exercise.trim()) ||
        !name && (!exercise || liftLibrary().some(s => s.exercise.toLowerCase()===exercise.toLowerCase()))) throw Error(t("Choose a unique exercise name"));
    if (!Number.isInteger(rest) || rest<0 || rest>3600 || increment!=null && !(Number.isFinite(increment) && increment>0)) throw Error(t("Use 0–3600 seconds and a positive increment."));
    const tags = [...new Set([...liftTags(exercise),...Array.from(dialog.querySelectorAll("[name=tag]:checked"),x => x.value)])];
    const prior = name ? currentExercise() : {category:$("#customCategory").value,timed:$("#customType").value==="Cardio"};
    const entry = {...prior,exercise,tags,rest,increment};
    return editPref("custom",(list = []) => [...list.filter(x => x.exercise.toLowerCase()!==exercise.toLowerCase()),entry])
      .then(() => routineActions.addLift(exercise));
  },
  addLift(name) { guardLift(); return queueNames([name],name); },
  liftMenu() {
    effects.sheet(t("Workout"),btn(esc(t("Copy Workout")),"copyWorkout","","listRow"));
  },
  routines() {
    effects.sheet(t("Routines"),routineList().map(({name,names,id},i) =>
      btn(`<span>${esc(routineNameLabel(name))}<small>${names.map(n=>esc(liftExLabel(n))).join(" · ")}</small></span>›`,"template",i,"listRow")+
      (id ? btn(esc(t("Delete routine")),"deleteRoutine",id,"link") : "")).join("")+
      (dayNames().length ? `<label>${esc(t("Routine name"))}<input id="routineName" maxlength="80"></label>`+btn(esc(t("Save current day")),"saveRoutine","","wide primary") : ""));
  },
  async saveRoutine() {
    const name = $("#routineName").value.trim();
    if (!name) throw Error(t("Enter a name"));
    const names = dayNames();
    const matches = r=>r.name.trim().toLowerCase()===name.toLowerCase();
    await editPref("routines",rows => {
      const list = validRoutines(rows);
      const prior = list.find(matches);
      const routine = {...prior,id:prior?.id ?? uid(),name,names};
      return prior ? list.flatMap(r=>r===prior ? [routine] : matches(r) ? [] : [r]) : [...list,routine];
    });
    routineActions.routines();
  },
  deleteRoutine(id) {
    const routine = validRoutines(state.routines).find(r => r.id===id);
    if (routine) effects.sheet(t("Delete routine?"),`<p>${esc(routine.name)}</p>`+
      btn(esc(t("Delete routine")),"confirmDeleteRoutine",id,"deleteSet wide"));
  },
  async confirmDeleteRoutine(id) {
    if (!id) return;
    await editPref("routines",(list = []) => list.filter(r => r?.id!==id));
    routineActions.routines();
  },
  template(i) {
    guardLift();
    const routine = routineList()[i];
    if (routine) return queueNames(routine.names);
  },
  copyWorkout() { copySheet(); },
  async copySelected(_,button) {
    guardLift();
    const ids = new Set(Array.from(dialog.querySelectorAll("[name=copySet]:checked"),x=>x.value));
    const rows = daySets($("#copyDate").value).filter(s => ids.has(s.id));
    if (!rows.length) throw Error(t("Choose sets to copy"));
    const stamp = new Date().toISOString();
    const sets = rows.map((s,i) => {
      const copy = {...s,id:uid(),date:lift.date,ts:stamp,order:stamp+":"+String(i).padStart(6,"0")};
      delete copy.pr;
      delete copy.replaces;
      delete copy.replacementId;
      return copy;
    });
    button.disabled=true;
    try { await logSets(sets); practice.selection=null; openLift(); }
    finally { button.disabled=false; }
  },
  exerciseMenu() {
    const names = dayNames(), i = names.indexOf(lift.exercise);
    effects.sheet(liftExLabel(lift.exercise),(i>0 ? btn(icon("Up")+esc(t("Move Up")),"reorder",-1,"listRow") : "")+
      (i<names.length-1 ? btn(icon("Down")+esc(t("Move Down")),"reorder",1,"listRow") : "")+
      btn(esc(groupFor(lift.exercise).next ? t("Remove superset") : t("Superset")),"superset","","listRow")+
      btn(esc(t("Edit exercise")),"editExercise","","listRow")+btn(esc(t("Remove from day")),"removeExercise","","listRow"));
  },
  reorder(dir) {
    guardLift();
    const names = dayNames(), i = names.indexOf(lift.exercise), j = i+Number(dir);
    if (i<0 || !names[j]) return;
    [names[i],names[j]] = [names[j],names[i]];
    return arrange(names,pairs().map(p=>[...p].sort((a,b)=>names.indexOf(a)-names.indexOf(b))));
  },
  superset(name) {
    guardLift();
    const first = lift.exercise, names = dayNames();
    if (groupFor(first).next) return arrange(names,pairs().filter(p=>!p.includes(first)));
    const options = names.filter(n=>n!==first && !groupFor(n).next);
    if (!options.includes(name)) return effects.sheet(t("Pair with"),options.map(n=>btn(esc(liftExLabel(n)),"superset",n,"listRow")).join("") || esc(t("Add another exercise to this day first.")));
    names.splice(names.indexOf(name),1);
    names.splice(names.indexOf(first)+1,0,name);
    return arrange(names,[...pairs(),[first,name]]);
  },
  editExercise() { customSheet(currentExercise()); },
  removeExercise() {
    const n = daySets().filter(s => s.exercise===lift.exercise).length;
    if (!n) return routineActions.confirmRemove();
    effects.sheet(t("Remove from day?"),`<p>${esc(liftExLabel(lift.exercise))} · ${esc(lift.date)} · ${esc(countLabel(n,"set"))}</p>`+btn(esc(t("Delete sets and remove")),"confirmRemove","","deleteSet wide"));
  },
  async confirmRemove() {
    guardLift();
    const rows = daySets().filter(s => s.exercise===lift.exercise);
    const liftQueue = {...state.liftQueue,[lift.date]:dayNames().filter(n => n!==lift.exercise)};
    const drafts = {...state.drafts};
    for (const id of [null,...rows.map(s=>s.id)]) delete drafts[JSON.stringify([lift.date,lift.exercise,id])];
    const supersets = {...state.supersets,[lift.date]:pairs().filter(p=>!p.includes(lift.exercise))};
    await logSets([],{liftQueue,drafts,supersets},rows);
    practice.selection=null; openLift();
  },
};
