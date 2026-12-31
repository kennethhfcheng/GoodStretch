import { effects, live, state } from "../../core/context.js";
import { $, btn, esc, icon } from "../../core/dom.js";
import {
  countLabel, currentLang, dateLocale, liftExLabel, localePack, muscleLabel, t,
  unitLabel
} from "../../core/i18n.js";
import { setTags, solvePlates } from "../../core/lift-tools.js";
import { matchesExercise } from "../../core/search.js";
import { isWarmup, localDay, offsetDay, planToday } from "../../core/rules.js";
import { context, savePrefs } from "../../core/store.js";
import { nativeBridge } from "../../io/native.js";
import { cancelTimer, formatTime, tickTimers, workoutTime } from "../../ui/timers.js";
import { metricLabel, metricValue } from "./charts.js";
import {
  barOptions, cardioPace, dateText, daySets, displayWeight, dot, fixed, guardLift, lift,
  liftLibrary, muscles, openLift, units
} from "./state.js";
import { kpis } from "../today.js";

export function workoutStats() {
  const w = state.workoutClock;
  const rows = daySets().filter(s=>Date.parse(s.ts)>=w.start && (!w.end || Date.parse(s.ts)<=w.end));
  const recovery = live.events.filter(e=>e.date===lift.date && e.k==="session" && e.src==="recovery").length;
  return [lift.date,workoutTime(),countLabel(rows.length,"set"),metricLabel(metricValue(rows,"Workout Volume") || 0,"Workout Volume"),
    countLabel(rows.filter(s=>live.trophies.has(s.id)).length,"PR"),t("Cardio ")+formatTime(metricValue(rows,"Duration") || 0)+
    " · "+metricLabel(metricValue(rows,"Distance") || 0,"Distance"),t("Recovery {done} done · {due} due",{done:recovery,due:
    planToday({...context(),date:lift.date,events:live.events,sets:daySets()}).filter(c=>c.src==="recovery").length})];
}

function trophy(s) {
  const pr = live.trophies.get(s.id);
  return pr ? '<svg class="cup" viewBox="0 0 24 24" role="img" aria-label="'+esc(pr)+' PR"><title>'+esc(pr)+' PR</title><path d="M6 2h12v2h5v3q0 6-7 6-1 2-3 2v4h5v3H6v-3h5v-4q-2 0-3-2-7 0-7-6V4h5zm0 4H3q0 4 4 5zm12 0-1 5q4-1 4-5z"/></svg>' : "";
}

export function platePreview(kg) {
  const opts = barOptions();
  const bar = Number(opts.barKg);
  if (!(Number.isFinite(bar) && bar >= 0 && bar <= 10000 && Number.isFinite(kg) && kg >= bar && kg <= 10000)) return "";
  const load = solvePlates(kg,{...opts,barKg:bar,nearest:true});
  const discs = load.perSide.map(({kg,count}) =>
    `<span class="plateDisc p${kg<5 ? kg*100 : kg}">${count>1 ? count+"×" : ""}${kg}</span>`).join("");
  return `<span class="platePreview"><span class="plateRow"><i class="plateBar"></i>${discs}<i class="plateBar"></i></span>
    <small>${load.exact ? "" : esc(t("Closest loadable"))+" · "+load.achievableKg+" kg<br>"}
    ${discs ? esc(t("Each side"))+" · "+fixed((load.achievableKg-load.barKg)/2)+" kg" : esc(t("Bar only"))}</small></span>`;
}

export function setLine(s,i,editable=false,prior=0,preview=false) {
  const cardio = !s.reps && (s.seconds || s.distance);
  const values = cardio ? [s.seconds ? formatTime(s.seconds) : "—",
    [s.distance ? fixed(s.distance)+" "+esc(s.distanceUnit || t("unit unknown")) : "",cardioPace(s)].filter(Boolean).join(" · "),
    s.calories != null ? esc(s.calories)+" kcal" : ""] :
    [isWarmup(s) ? '<b class="wBadge">W</b>' : trophy(s),fixed(displayWeight(s.weightKg || 0))+" "+esc(unitLabel(units())),esc(s.reps)+" "+esc(t("reps"))+(live.trophies.has(s.id) ?
      ' <b class="prBadge">'+esc(live.trophies.get(s.id))+' PR</b>' : "")];
  if (preview && !cardio && !isWarmup(s)) {
    const pr = live.trophies.get(s.id);
    values[0] = esc(t("Set {n}",{n:i+1}))+(pr ? " · PR" : "");
    if (pr) values[2] = esc(s.reps)+" "+esc(t("reps"))+" "+trophy(s);
  }
  const ghost = prior && !isWarmup(s) ? `<span class="ghostFill" style="width:${Math.min(100,100*s.weightKg*s.reps/prior)}%"></span>` : "";
  const badges = [isWarmup(s) ? t("Warmup") : s.tag && t(setTags[s.tag]),s.rpe && "RPE "+s.rpe].filter(Boolean).join(" · ");
  const content = ghost+(editable ? "<small>"+(i+1)+"</small>" : "")+values.map(v => "<span>"+v+"</span>").join("")+
    (badges || s.notes ? "<small class='setNote'>"+(badges ? "<b>"+esc(badges)+"</b> " : "")+esc(s.notes)+"</small>" : "");
  const cls = "setLine"+(cardio ? " cardio" : preview && live.trophies.has(s.id) ? " recordSet" : "");
  return editable ? btn(content,"editSet",s.id,cls+" editable",'aria-pressed="'+(lift.editingSet===s.id)+'"') : '<span class="'+cls+'">'+content+'</span>';
}

export function liftPicker(term = "",category = "All") {
  const recent = new Map();
  if (!term.trim()) live.sets.forEach((s,i)=>recent.set(s.exercise,i+1));
  return liftLibrary().filter(ex => (category==="All" || ex.category===category) && matchesExercise(term,ex.exercise,liftExLabel(ex.exercise)))
    .sort((a,b)=>(recent.get(b.exercise)||0)-(recent.get(a.exercise)||0))
    .map(ex => btn(`<span>${dot(ex.category)} ${esc(liftExLabel(ex.exercise))}</span><small>${esc(muscleLabel(ex.category))}</small>`,"addLift",ex.exercise,"listRow")).join("") || `<p>${esc(t("No matches"))}</p>`;
}

function pickerContent(category="All",term="") {
  return `<input type="search" aria-label="${esc(t("Search exercises"))}" placeholder="${esc(t("Search exercises"))}" class="liftSearch" value="${esc(term)}">
    <div class="row wrap categoryList">${["All",...Object.keys(muscles)].map(c => btn((c==="All" ? "" : dot(c))+esc(muscleLabel(c)),"category",c,"chip",'aria-pressed="'+(c===category)+'"')).join("")}</div>
    ${btn(icon("Plus")+esc(t("Add Custom Exercise")),"custom","","link")}<div class="pickerList">${liftPicker(term,category)}</div>`;
}

function calendar(day) {
  const first = day.slice(0,8)+"01", month = new Date(first).toLocaleDateString(dateLocale(),{month:"long",year:"numeric",timeZone:"UTC"});
  let grid = "<span></span>".repeat(new Date(first).getUTCDay()), count=0;
  const library = new Map(liftLibrary().map(ex => [ex.exercise,ex.category]));
  const days = new Map();
  for (const s of live.sets) if (s.date.slice(0,7)===day.slice(0,7)) {
    if (!days.has(s.date)) days.set(s.date,new Set());
    days.get(s.date).add(library.get(s.exercise));
  }
  for (let d=first; d.slice(0,7)===first.slice(0,7); d=offsetDay(d,1)) {
    const categories = [...(days.get(d) || [])];
    if (categories.length) count++;
    grid += btn(+d.slice(-2)+'<span>'+categories.map(dot).join("")+'</span>',"calendar",d,d===localDay() ? "todayCell" : "",
      'aria-pressed="'+(d===day)+'" aria-label="'+esc([d,...categories.map(muscleLabel)].join(" "))+'"');
  }
  const names = [...new Set(daySets(day).map(s => s.exercise))];
  const weekdays = localePack()?.weekdays || [..."SMTWTFS"];
  const workoutCount = currentLang() === "zh-Hant" ? countLabel(count,"workout") : countLabel(count,"workout").toUpperCase();
  effects.sheet(month,`<div class="calendar">${weekdays.map(c => "<small>"+esc(c)+"</small>").join("")+grid}</div>
    <div class="dateBar">${btn(icon("ChevronLeft"),"calendar",offsetDay(first,-1).slice(0,8)+"01","",`aria-label="${esc(t("Previous month"))}"`)}<b>${esc(workoutCount)}</b>${btn(icon("ChevronRight"),"calendar",offsetDay(first,32).slice(0,8)+"01","",`aria-label="${esc(t("Next month"))}"`)}</div>
    <div class="row spread"><b>${esc(dateText(day))}</b>${btn(esc(t("Today")),"liftDay",0)+btn(esc(t("Go")),"goDay",day,"primary")}</div>`+
    (names.map(n => "<p>"+dot(library.get(n))+" "+esc(liftExLabel(n))+"</p>").join("") || `<small>${esc(t("No exercises"))}</small>`));
}

export const logActions = {
  summary() {
    const [day,time,...stats] = workoutStats();
    effects.sheet(t("Workout summary"),`<div class="row spread">${day}<b data-workout-clock>${time}</b></div>
      ${kpis([[t("Sets"),parseInt(stats[0])],[t("Volume"),stats[1]],[t("PRs"),parseInt(stats[2])]])}
      <p>${esc(stats[3])}</p><p>${esc(stats[4])}</p><div class="row">${btn(esc(t("Share")),"shareWorkout","","primary")+
      (state.workoutClock.end ? "" : btn(esc(t("Finish workout")),"finishWorkout"))}</div>`);
  },
  finishWorkout() {
    state.workoutClock.end = Date.now();
    savePrefs("workoutClock");
    cancelTimer("rest"); tickTimers(); logActions.summary();
  },
  async shareWorkout() {
    const title = t("GoodStretch workout"), text = workoutStats().join("\n");
    if (nativeBridge.shareText(title,text)) return;
    if (navigator.share) return navigator.share({title,text});
    try { await navigator.clipboard.writeText(text); effects.toast(t("Summary copied")); }
    catch { effects.sheet(title,`<textarea readonly rows="8">${esc(text)}</textarea>`); }
  },
  liftDay(n) { lift.date = +n ? offsetDay(lift.date,+n) : localDay(); openLift(); },
  goDay(day) { lift.date=day; openLift(); },
  calendar(day) { calendar(day || lift.date); },
  picker() { guardLift(); effects.sheet(t("Exercises"),pickerContent()); },
  category(c) { effects.sheet(t("Exercises"),pickerContent(c,$(".liftSearch").value)); },
  openExercise(name) { guardLift(); openLift(name); },
  backLift() { openLift(); },
};
