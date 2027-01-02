import { effects, live, state } from "../../core/context.js";
import { $, btn, esc, icon } from "../../core/dom.js";
import { countLabel, liftExLabel, metricName, t, unitLabel } from "../../core/i18n.js";
import { buildRepMaxTable, buildWarmupRamp, setTags, solvePlates } from "../../core/lift-tools.js";
import { isWarmup, localDay } from "../../core/rules.js";
import { editPref, savePrefs } from "../../core/store.js";
import { elapsedSeconds } from "../../core/time.js";
import { closeSheet } from "../../ui/sheets.js";
import { formatTime, startTimer, tickTimers } from "../../ui/timers.js";
import { exerciseGraph, metricLabel, metricValue } from "./charts.js";
import { setLine } from "./log.js";
import { customSheet } from "./routines.js";
import {
  barOptions, cardioPace, currentExercise, dateText, dateTitle, daySets, decimal,
  displayWeight, distanceKm, exerciseSets, factor, groupFor, groupedDays, guardLift,
  lift, openLift, options, subTabs, units, workoutLink
} from "./state.js";

export function draftKey() { return JSON.stringify([lift.date,lift.exercise,lift.editingSet]); }
export function timedEditor(ex,s) {
  return s ? !!(s.seconds || s.distance) && (!s.reps || ex.timed) : ex.timed;
}
export function liftDraft(ex) {
  const key = draftKey();
  const s = (lift.editingSet ? live.sets.find(s => s.id===lift.editingSet) :
    exerciseSets(ex.exercise).filter(s => s.date <= lift.date).at(-1)) || {};
  const existing = state.drafts[key];
  if (!existing || existing.prefill && existing.sourceId !== s.id) {
    state.drafts[key] = {prefill:true,sourceId:s.id,weight:s.weightKg == null ? "" : displayWeight(s.weightKg),originalKg:s.weightKg,
      unit:units(),reps:s.reps ?? "",time:s.seconds ? formatTime(s.seconds) : "",distance:s.distance || "",
      distanceUnit:lift.editingSet || s.distance ? s.distanceUnit ?? "" : (/row|erg/i.test(ex.exercise) ? "m" : "km"),calories:lift.editingSet ? s.calories ?? "" : "",
      warmup:!!lift.editingSet && !!isWarmup(s),notes:lift.editingSet ? s.notes || "" : "",
      rpe:lift.editingSet ? s.rpe : null,tag:lift.editingSet ? s.tag : null};
  }
  const d = state.drafts[key];
  if (d.unit && d.unit !== units() && String(d.weight ?? "").trim()) {
    d.originalKg ??= decimal(d.weight)*(d.unit==="lbs" ? .45359237 : 1);
    d.weight = displayWeight(d.originalKg);
  }
  d.unit = units();
  return d;
}

export function cardioFields(d) {
  const seconds = elapsedSeconds(d.time), distance = d.distance ? decimal(d.distance) : null;
  const calories = d.calories === "" || d.calories == null ? null : decimal(d.calories);
  if (!Number.isSafeInteger(seconds) || seconds<0 || distance != null && !(Number.isFinite(distance) && distance>0) ||
      calories != null && !(Number.isFinite(calories) && calories>=0) || !(seconds || distance))
    throw Error(t("Enter a time or positive distance and check calories."));
  return {seconds,distance,distanceUnit:d.distanceUnit,calories,weightKg:null,reps:null};
}

export function strengthFields(d) {
  if (!String(d.weight ?? "").trim()) {
    $('[data-lift="weight"]')?.focus?.();
    throw Error(t("Enter weight (or 0 for bodyweight)"));
  }
  const weightKg = d.originalKg ?? +(decimal(d.weight)*factor()).toFixed(6), reps = decimal(d.reps);
  if (!Number.isFinite(weightKg) || weightKg<0 || !Number.isSafeInteger(reps) || reps<1)
    throw Error(t("Enter a non-negative weight and whole reps."));
  if (weightKg > 10000) throw Error(t("Use 0–10000 kg"));
  return {weightKg,reps,seconds:0};
}

function paceLabel(d) {
  try { return cardioPace({...cardioFields(d),exercise:lift.exercise}) || "—"; }
  catch { return "—"; }
}

function powerTools(ex) {
  const last = exerciseSets(ex.exercise).findLast(s=>s.date<=lift.date && !isWarmup(s));
  return '<div class="row wrap">'+(last ? btn(esc(t("Last: "))+displayWeight(last.weightKg || 0)+" "+esc(unitLabel(units()))+" × "+esc(last.reps),"lastSet",last.id,"link prev") : "")+
    btn(icon("Plates")+esc(t("Plates")),"plates","","chip")+(lift.editingSet ? "" : btn(esc(t("Warmup Ramp")),"ramp","","chip"))+'</div>';
}

function intensity(d,name) {
  const best = live.bests[name]?.maxE1rm;
  if (!best) return "";
  const n = 100*(d.originalKg ?? decimal(d.weight)*factor())/best;
  if (d.weight==="" || !Number.isFinite(n) || n<0) return esc(t("— % e1RM"));
  const pos = p => Math.min(100,p/1.1)+"%";
  const level = n>100 ? `<b class="prZone">${esc(t("PR Zone ★"))}</b>` : esc(n>=85 ? t("Very heavy") : n>=70 ? t("Heavy") : t("Light"));
  return `<div class="rmHead"><span>${esc(t("{n}% e1RM",{n:Math.round(n)}))}</span><span>${level}</span></div><div class="rmTrack">
    <i class="rmFill" style="width:${pos(n)}"></i>${[70,85,100].map(p=>`<i class="rmTick" style="left:${pos(p)}" title="${p}%"></i>`).join("")}
    <i class="rmNeedle" style="left:${pos(n)}"></i></div>`;
}

export function updateMeter(d) {
  const el = $(".rmMeter");
  if (el) el.innerHTML = intensity(d,lift.exercise);
}

function trackForm(ex,rows) {
  const d = liftDraft(ex);
  const timed=timedEditor(ex,rows.find(s=>s.id===lift.editingSet));
  const meter = intensity(d,ex.exercise);
  const last = !ex.timed && exerciseSets(ex.exercise).findLast(s=>s.date<lift.date && !isWarmup(s));
  const prior = last && daySets(last.date).reduce((v,s)=>s.exercise===ex.exercise && !isWarmup(s) ? Math.max(v,s.weightKg*s.reps) : v,0);
  const input = (key,label,mode="decimal",hint="") => `<input aria-label="${esc(label)}" data-lift="${key}" inputmode="${mode}"
    value="${esc(d[key])}" placeholder="${esc(hint)}" maxlength="${key==="notes" ? 2000 : 12}">`;
  const stepper = (key,label,mode) => {
    const step = key==="reps" ? 1 : ex.increment || state.weightStep || 2.5;
    const control = dir => btn((dir<0 ? "−" : "+")+'<span class="stepSub">'+esc(step)+'</span>',"step",key+":"+dir,"",
      `aria-label="${esc((dir<0 ? t("Decrease ") : t("Increase "))+label)}"`);
    return `<div class="stepper"><b>${esc(label)}</b><div>${control(-1)+input(key,label,mode)+control(1)}</div></div>`;
  };
  const note = Object.hasOwn(state.exerciseNotes,ex.exercise) ? state.exerciseNotes[ex.exercise] : "";
  return `<section class="trackForm">
    <details class="pinnedNote"><summary>${esc(t("Pinned note"))} · ${esc(note || t("Edit"))}</summary>
      <div class="row"><input id="pinned" maxlength="500" aria-label="${esc(t("Pinned note"))}" value="${esc(note)}">${btn(esc(t("Save")),"pin","","chip")}</div></details>
    ${timed ?
    `<div class="two"><label>${esc(t("Time"))} ${input("time",t("Time"),"text",t("mm:ss or hh:mm:ss"))}</label><label>${esc(t("Calories (kcal)"))} ${input("calories",t("Calories"),"decimal",t("Optional"))}</label></div>
    <div class="two"><label>${esc(t("Distance"))} ${input("distance",t("Distance"))}</label><label>${esc(t("Unit"))}<select data-lift="distanceUnit">${distanceKm(d)==null ? `<option value="">${esc(t("Unknown"))}</option>` : ""}${options(["km","m","mi","yd"],d.distanceUnit)}</select></label></div>
    <div class="row spread">${esc(t("Pace"))} <b id="pace">${paceLabel(d)}</b></div>` :
    stepper("weight",t("WEIGHT ({unit})",{unit:unitLabel(units())}),"decimal")+(meter ? `<div class="rmMeter" aria-live="polite">${meter}</div>` : "")+stepper("reps",t("REPS"),"numeric")+powerTools(ex)}
    ${timed ? "" : `<div class="row wrap effort">${btn("W","warmup","","chip",`aria-label="${esc(t("Warmup"))}" aria-pressed="${!!d.warmup}"`)}
      ${Object.entries(setTags).map(([tag,label])=>btn(esc(t(label)),"warmup",tag,"chip",`aria-pressed="${d.tag===tag}"`)).join("")}
      <select data-lift="rpe" aria-label="RPE"><option value="">RPE</option>${options(Array.from({length:9},(_,i)=>6+i/2),+d.rpe,n=>n+" (RIR "+(10-n)+")")}</select>
    </div>`}${input("notes",t("Comment"),"text",t("Comment"))}
    <div class="saveActions">${btn(esc(lift.editingSet ? t("UPDATE") : t("SAVE")),"commitSet","","saveSet")+
      (lift.editingSet ? btn(esc(t("DELETE")),"deleteSet","","deleteSet") : "")+btn(esc(t("CLEAR")),"clearSet","","clearSet")}</div></section>
    ${workoutLink()}<section class="trackList"><b>${esc(dateTitle())} · ${esc(countLabel(rows.length,"set"))}</b>${rows.map((s,i) => setLine(s,i,true,prior)).join("")}</section>`;
}

export function exerciseScreen(ex) {
  const rows = exerciseSets(ex.exercise);
  const days = lift.tab==="HISTORY" ? groupedDays(rows).reverse() : [];
  const history = () => days.slice(0,lift.historyLimit).map(([date,sets]) =>
    `<section class="trackList">${btn(esc(dateText(date,true)),"historyDay",date,"listRow")}${sets.map((s,i) => setLine(s,i)).join("")}</section>`).join("")+(days.length>lift.historyLimit ? btn(esc(t("Load more")),"moreHistory","","wide") : "") || `<p>${esc(t("No sets yet"))}</p>`;
  return `<div class="liftPage"><div class="exerciseTop">${btn(icon("Back"),"backLift","","link",`aria-label="${esc(t("Back"))}"`)}<h2>${groupFor(ex.exercise).label}${esc(liftExLabel(ex.exercise))}<small>${esc(dateTitle())}</small></h2>
    ${btn(icon("Timer"),"restTimer","","link",`aria-label="${esc(t("Rest Timer"))}"`)+btn(icon("Trophy"),"records","","link",`aria-label="${esc(t("PRs"))}"`)+btn(icon("More"),"exerciseMenu","","link",`aria-label="${esc(t("Exercise menu"))}"`)}</div>
    ${subTabs(lift.tab,"liftTab")}${lift.tab==="TRACK" ? trackForm(ex,rows.filter(s => s.date===lift.date)) :
    lift.tab==="HISTORY" ? history() : exerciseGraph(ex,rows)}</div>`;
}

function exercisePRs(ex) {
  const best = live.bests[ex.exercise];
  if (ex.timed) {
    const sets = exerciseSets(ex.exercise);
    return effects.sheet(t("Personal records"),["Duration","Distance","Calories"].map(metric => {
      const vals = sets.map(s => metricValue([s],metric)).filter(Number.isFinite);
      return "<p>"+esc(metricName(metric))+" · "+(vals.length ? esc(metricLabel(Math.max(...vals),metric)) : "—")+"</p>";
    }).join(""));
  }
  if (!best) return effects.sheet(t("Personal records"),`<p>${esc(t("No working sets yet"))}</p>`);
  const observed = new Map();
  for (const s of exerciseSets(ex.exercise)) if (!isWarmup(s) && s.reps)
    observed.set(s.reps,Math.max(observed.get(s.reps) || 0,s.weightKg || 0));
  const table = buildRepMaxTable(best.maxE1rm);
  const grid = rows => '<div class="rmTable">'+rows.map(({reps,kg})=>`<div><small>${esc(reps)}RM</small>${displayWeight(kg)}</div>`).join("")+'</div>';
  effects.sheet(t("Personal records"),`<h3>${esc(t("Observed · {unit}",{unit:unitLabel(units())}))}</h3>`+grid([...observed].sort(([a],[b])=>a-b).map(([reps,kg])=>({reps,kg})))+
    (table.reps.length ? `<h3>${esc(t("Estimated · Brzycki · {unit}",{unit:unitLabel(units())}))}</h3>${grid(table.reps)}<div class="pctRow">${table.percentages.filter(p=>[70,80,85,90].includes(p.percent))
      .map(p=>btn(p.percent+"%<br>"+displayWeight(p.kg),"fillWeight",p.kg,"pctChip")).join("")}</div>` : ""));
}

export function readLiftField(input) {
  const key = input.dataset.lift;
  const d = liftDraft(currentExercise());
  d.prefill = false;
  d[key] = input.value;
  if (key==="weight") { delete d.originalKg; updateMeter(d); }
  savePrefs("drafts");
  if ($("#pace")) $("#pace").textContent = paceLabel(d);
}

export const trackActions = {
  async pin() {
    const input=$("#pinned"), name = lift.exercise, note = input.value.trim().slice(0,500);
    if (["__proto__","prototype","constructor"].includes(name)) throw Error(t("Invalid name"));
    if (input.saving===note || state.exerciseNotes[name]===note) return;
    input.saving=note;
    try {
      await editPref("exerciseNotes",notes=>{
        const next={...notes};
        if (note) next[name]=note;
        else delete next[name];
        return next;
      });
    } finally { delete input.saving; }
    if (input.isConnected) input.closest("details").querySelector("summary").textContent=t("Pinned note")+" · "+(note || t("Edit"));
  },
  moreHistory() { lift.historyLimit+=25; effects.render(); },
  lastSet(id) {
    const last = live.sets.find(s=>s.id===id);
    liftDraft(currentExercise()).reps = last.reps;
    trackActions.fillWeight(last.weightKg || 0);
  },
  fillWeight(kg) {
    Object.assign(liftDraft(currentExercise()),{weight:displayWeight(+kg),originalKg:+kg,prefill:false});
    lift.tab="TRACK"; savePrefs("drafts"); closeSheet(); effects.render();
  },
  plates() {
    const d = liftDraft(currentExercise());
    const target = d.originalKg ?? decimal(d.weight)*factor();
    if (!Number.isFinite(target) || target < 0 || target > 10000) throw Error(t("Use 0–10000 kg"));
    const best = solvePlates(target,{...barOptions(),nearest:true});
    effects.sheet(t("Plate Calculator"),`<p>${esc(t("Target {target} kg · {bar} kg bar",{target:+target.toFixed(3),bar:best.barKg}))}</p>
      <b>${esc(best.exact ? t("Load") : t("Closest loadable"))} · ${best.achievableKg} kg</b>
      <p>${esc(t("Each side"))}</p><div class="plateRow"><i class="plateBar"></i>
      ${best.perSide.map(({kg,count})=>`<span class="plateDisc p${kg<5 ? kg*100 : kg}">${count>1 ? count+"×" : ""}${kg}</span>`).join("") || esc(t("Bar only"))}</div>
      ${btn(esc(t("Use {val} {unit}",{val:displayWeight(best.achievableKg),unit:unitLabel(units())})),"fillWeight",best.achievableKg,"wide primary")}`);
  },
  ramp() {
    const f = strengthFields(liftDraft(currentExercise()));
    if (!Number.isFinite(f.weightKg) || f.weightKg < 0 || f.weightKg > 10000) throw Error(t("Use 0–10000 kg"));
    const rows = buildWarmupRamp(f.weightKg,f.reps,barOptions());
    effects.sheet(t("Warmup Ramp"),rows.map(s=>btn(esc(t("Log {w} {unit} × {r}",{w:displayWeight(s.weightKg),unit:unitLabel(units()),r:s.reps})),"logWarmup",s.weightKg+":"+s.reps,"listRow")).join("") ||
      `<p>${esc(t("Enter a working weight above the bar."))}</p>`);
  },
  liftTab(tab) { lift.tab=tab; effects.render(); },
  historyDay(day) { lift.date=day; openLift(lift.exercise); },
  records() { exercisePRs(currentExercise()); },
  restTimer() {
    guardLift();
    if (lift.date!==localDay()) throw Error(t("Rest timers are available today"));
    if (state.rest) return tickTimers();
    const seconds = currentExercise().rest;
    if (!seconds) return customSheet(currentExercise());
    return startTimer("rest",seconds);
  },
  adjust(n) {
    const t = state.rest;
    if (t) return startTimer("rest",+n ? (t.endsAt-Date.now())/1000+Number(n) : 0,t.started);
  },
};
