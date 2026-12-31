import { effects } from "../../core/context.js";
import { $, btn, dialog, esc, icon } from "../../core/dom.js";
import { cardTitle, countLabel, liftExLabel, muscleLabel, t, unitLabel } from "../../core/i18n.js";
import { localDay, planToday } from "../../core/rules.js";
import { context } from "../../core/store.js";
import { analysisActions, analysisSheet } from "./analytics.js";
import { bodyActions, bodySheet } from "./body.js";
import { chartActions, metricLabel, metricValue } from "./charts.js";
import { liftPicker, logActions, platePreview, setLine } from "./log.js";
import { copySheet, routineActions } from "./routines.js";
import { setActions } from "./sets.js";
import {
  currentExercise, dateTitle, dayNames, daySets, displayWeight, fixed, groupFor, lift,
  liftLibrary, units, workoutLink
} from "./state.js";
import { exerciseScreen, readLiftField, trackActions } from "./track.js";
import { pauseCard, safetyCard } from "../today.js";

export function liftView() {
  const cards = planToday(context());
  if (cards[0].id === "safety") return safetyCard(cards[0].storageHold);
  const notice = cards[0].id === "pause" ? pauseCard() : "";
  if (lift.exercise && currentExercise()) return notice+exerciseScreen(currentExercise());
  const library = liftLibrary(), rows = daySets(), names = dayNames();
  const recovery = lift.date===localDay() ? cards.filter(c=>c.src==="recovery") : [];
  return notice+`<div class="liftPage" id="dayLog"><div class="dateBar">
    ${btn(icon("ChevronLeft"),"liftDay",-1,"",`aria-label="${esc(t("Previous day"))}"`)+btn(icon("Calendar")+esc(dateTitle()),"calendar","","dateJump",`aria-label="${esc(t("Calendar · {date}",{date:dateTitle()}))}"`)+
      btn(icon("ChevronRight"),"liftDay",1,"",`aria-label="${esc(t("Next day"))}"`)}</div>
    <div class="liftTools">${btn(icon("Chart")+esc(t("Analysis")),"analysis")+btn(icon("Body")+esc(t("Body")),"body")+btn(esc(t("Routines")),"routines")+btn(icon("More"),"liftMenu","","more",`aria-label="${esc(t("Workout menu"))}"`)}</div>
    ${recovery.length ? '<div class="recoveryStrip">'+recovery.map(c=>btn(icon("Play")+esc(cardTitle(c)),"choose",c.id,"recoveryChip")).join("")+'</div>' : ""}
    ${workoutLink()}
    ${names.map(name => {
      const sets = rows.filter(s => s.exercise === name), ex = library.find(ex => ex.exercise === name), cat = ex?.category;
      const metric = ex?.timed ? "Duration" : "Workout Volume";
      const top = sets.reduce((kg,s)=>s.reps && Number.isFinite(s.weightKg) ? Math.max(kg,s.weightKg) : kg,0);
      const summary = top ? esc(t("Top set"))+" · "+fixed(displayWeight(top))+" "+esc(unitLabel(units()))+"<br>" : "";
      return `<section class="liftCard">`+
        btn(`<span class="cardTitle"><span>${groupFor(name).label}${esc(liftExLabel(name))}</span><small>${summary}${esc(muscleLabel(cat))} ›</small></span>`+
          (sets.length ? `<small class="deltaPill flat">${esc(countLabel(sets.length,"set"))} · ${esc(metricLabel(metricValue(sets,metric) || 0,metric))}</small>` : "")+
          (top ? platePreview(top) : "")+
          (sets.length ? sets.slice(0,5).map((s,i) => setLine(s,i,false,0,true)).join("") : `<small>${esc(t("Tap to log your first set"))}</small>`),"openExercise",name,"cardOpen")+
        (sets.length > 5 ? `<details><summary>${esc(t("{n} more",{n:sets.length-5}))}</summary>${btn(sets.slice(5).map((s,i) => setLine(s,i+5,false,0,true)).join(""),"openExercise",name,"cardOpen")}</details>` : "")+"</section>";
    }).join("") || `<section class="emptyLog"><h2>${esc(t("No exercises yet"))}</h2><p class="muted">${esc(t("Choose an exercise or load a routine."))}</p>${btn(icon("Plus")+esc(t("Add exercise")),"picker","","primary")}</section>`}
    ${btn(icon("Plus"),"picker","","fabAdd",`aria-label="${esc(t("Add exercise"))}"`)}</div>`;
}

export const liftActions = {
  ...logActions, ...trackActions, ...setActions, ...routineActions,
  ...chartActions, ...analysisActions, ...bodyActions
};

let swipeStart;
document.addEventListener("touchstart",e => {
  swipeStart = e.target.closest("#dayLog") && !e.target.closest(".recoveryStrip") && !dialog.open && e.touches.length === 1 ? e.touches[0] : null;
},{passive:true});
document.addEventListener("touchend",e => {
  if (!swipeStart) return;
  const dx = e.changedTouches[0].clientX-swipeStart.clientX, dy = e.changedTouches[0].clientY-swipeStart.clientY;
  swipeStart = null;
  if (Math.abs(dx)>55 && Math.abs(dx)>2*Math.abs(dy)) liftActions.liftDay(dx<0 ? 1 : -1);
},{passive:true});
document.addEventListener("input",e => {
  const el = e.target;
  if (el.matches(".liftSearch")) $(".pickerList").innerHTML = liftPicker(el.value,$(".categoryList [aria-pressed=true]").dataset.value);
  if (el.dataset.lift) readLiftField(el);
});
document.addEventListener("change",e => {
  const {id,value,dataset} = e.target;
  if (id==="pinned") trackActions.pin().catch(error=>effects.toast(t(error.message)));
  if (id==="chartMetric") { lift.chartMetric=value; effects.render(); }
  if (id==="bodyMetric") { lift.chartMetric=value; bodySheet(); }
  if (id==="analysisFilter") { lift.analysisFilter=value; analysisSheet(); }
  if (id==="copyDate") copySheet(value);
  if (id==="customCategory") $("#customType").value = value==="Cardio" ? "Cardio" : "Strength";
  if (dataset.copy!=null) for (const box of e.target.closest("fieldset").querySelectorAll("[name=copySet]")) box.checked = e.target.checked;
});
document.addEventListener("keydown",e => {
  if (e.target.id==="pinned" && e.key==="Enter") e.target.blur();
  if (e.target.dataset.action==="point" && ["Enter"," "].includes(e.key)) {
    e.preventDefault(); liftActions.point(e.target.dataset.value,e.target);
  }
});
let repeatStep;
function stopRepeat() { clearTimeout(repeatStep); }
document.addEventListener("pointerdown",e=>{
  const button = e.target.closest('[data-action="step"]');
  if (!button || e.button || !e.isPrimary) return;
  stopRepeat();
  button.setPointerCapture(e.pointerId);
  button.repeated = false;
  repeatStep = setTimeout(function again() {
    if (!button.isConnected || !button.hasPointerCapture(e.pointerId)) return;
    button.repeated = true;
    liftActions.step(button.dataset.value);
    repeatStep = setTimeout(again,90);
  },350);
});
for (const event of ["pointerup","pointercancel","lostpointercapture"]) document.addEventListener(event,stopRepeat);
