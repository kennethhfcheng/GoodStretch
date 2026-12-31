import { effects, live, state } from "../../core/context.js";
import { btn, esc, icon } from "../../core/dom.js";
import { currentLang, t } from "../../core/i18n.js";
import { liftTags, localDay, offsetDay, planToday } from "../../core/rules.js";
import { context, save } from "../../core/store.js";
import { closeSheet } from "../../ui/sheets.js";
import { formatTime, workoutTime } from "../../ui/timers.js";

export const lift = {
  date: localDay(), exercise: null, tab: "TRACK", editingSet: null, historyLimit: 25,
  chartRange: "all", chartMetric: "", bodyTab: "TRACK", analysisFilter: "All",
  analysisTab: "VOLUME", breakdownDays: 7
};

export const muscles = {Abs:"#2eac8f",Back:"#3986df",Biceps:"#9965d9",Cardio:"#eb5e68",Chest:"#eb9145",Legs:"#4aa64f",Shoulders:"#25a9ca",Triceps:"#d75da8"};
const seed = [
  ["Flat Barbell Bench Press","Chest",150],["Incline Barbell Bench Press","Chest",150],
  ["Decline Barbell Bench Press","Chest",150],["Seated Machine Fly","Chest"],["Seated Dips","Triceps"],
  ["Seated Machine Curl","Biceps"],["Back Squat","Legs",180],["Zercher Squat","Legs",180],
  ["Deadlift","Back",180],["Romanian Deadlift","Legs",150],["Bulgarian Split Squat","Legs",120],
  ["Pull-Up","Back"],["Barbell Row","Back"],["Overhead Press","Shoulders"],["Plank","Abs"],
  ...["Tennis","Running","Rowing / Erg","Zone 2 Bike"].map(name => [name,"Cardio",0])
].map(([exercise,category,rest=90]) => ({exercise,category,rest,tags:liftTags(exercise),timed:category === "Cardio"}));
export const defaultRoutines = [
  {name:"Squat Day",names:["Back Squat","Romanian Deadlift","Bulgarian Split Squat"]},
  {name:"Bench Day",names:["Flat Barbell Bench Press","Incline Barbell Bench Press","Seated Dips"]}
];
export const units = () => state.weightUnit === "lbs" ? "lbs" : "kgs";
export const factor = () => units() === "lbs" ? .45359237 : 1;
export const displayWeight = kg => +(kg/factor()).toFixed(3);
export const fixed = n => Number.isInteger(+n) ? (+n).toFixed(1) : String(+n);
export const decimal = value => Number(String(value).replace(",","."));
export const dot = category => '<i style="background:'+(Object.hasOwn(muscles,category) ? muscles[category] : "var(--muted)")+'"></i>';
export const daySets = (day = lift.date) => live.byDate.get(day) || [];
export const exerciseSets = name => live.byExercise.get(name) || [];
export const dayNames = () => [...new Set([...(state.liftQueue?.[lift.date] || []),...daySets().map(s => s.exercise)])];
export const dateText = (day,long = false) => {
  const s = new Date(day+"T12:00:00").toLocaleDateString(currentLang() === "zh-Hant" ? "zh-Hant" : "en-US",
    {weekday:long ? "long" : "short",month:long ? "long" : "short",day:"numeric",year:day.slice(0,4) !== localDay().slice(0,4) ? "numeric" : undefined});
  return currentLang() === "zh-Hant" ? s : s.toUpperCase();
};
export function dateTitle() {
  return lift.date === localDay() ? t("Today") : lift.date === offsetDay(localDay(),-1) ? t("Yesterday") : dateText(lift.date);
}

export function liftLibrary() {
  const map = new Map(seed.map(ex => [ex.exercise,ex]));
  for (const [name,rows] of live.byExercise) if (!map.has(name)) {
    const s = rows[0];
    const timed = !s.reps && !!(s.seconds || s.distance || s.category === "Cardio");
    map.set(s.exercise,{exercise:s.exercise,category:timed ? "Cardio" : s.category || "Strength",rest:timed ? 0 : 90,
      tags:s.tags || liftTags(s.exercise),timed});
  }
  for (const ex of state.custom) map.set(ex.exercise,{category:ex.timed ? "Cardio" : "Strength",...ex});
  return [...map.values()];
}

export function currentExercise() { return liftLibrary().find(x => x.exercise === lift.exercise); }
export function guardLift() {
  if (planToday(context())[0]?.id === "safety") {
    closeSheet(); effects.render(); throw Error(t("Safety alert active"));
  }
}

export function queueNames(names,open) {
  return arrange([...new Set([...dayNames(),...names])],null,open);
}
export const pairs = () => state.supersets?.[lift.date] || [];
export function groupFor(name) {
  const pair = pairs().find(p=>p.includes(name));
  if (!pair) return {label:"",last:true};
  const i = pair.indexOf(name);
  return {label:String.fromCharCode(65+pairs().indexOf(pair))+(i+1)+" · ",last:i===1,next:pair[1-i]};
}

export async function arrange(names,groups,open) {
  const prefs = {liftQueue:{...state.liftQueue,[lift.date]:names}};
  if (groups) prefs.supersets = {...state.supersets,[lift.date]:groups};
  await save({training:true,prefs});
  Object.assign(state,prefs);
  openLift(open);
}

export function workoutLink() {
  return state.workoutClock?.date===lift.date ? btn(icon("Timer")+'<span data-workout-clock>'+workoutTime()+'</span> · '+esc(t("Summary")),"summary","","link") : "";
}

export function openLift(name = null,tab = "TRACK") {
  lift.historyLimit = 25;
  lift.exercise = name;
  lift.editingSet = null;
  lift.tab = tab;
  lift.chartMetric = "";
  lift.chartRange = "all";
  closeSheet(); effects.render(); window.scrollTo?.(0,0);
}

export function distanceKm(s) {
  const unit = {km:1,m:.001,mi:1.609344,yd:.0009144}[s.distanceUnit];
  return Number.isFinite(unit) ? s.distance*unit : null;
}

export function cardioPace(s) {
  const km = distanceKm(s), row = /row|erg/i.test(s.exercise);
  return km && s.seconds ? formatTime(Math.round(s.seconds/km/(row ? 2 : 1)))+(row ? "/500m" : "/km") : "";
}

export function options(list,selected,label = x => x) {
  return list.map(s => `<option value="${esc(s)}"${s===selected ? " selected" : ""}>${esc(label(s))}</option>`).join("");
}

export function subTabs(active,action,tabs=["TRACK","HISTORY","GRAPH"]) {
  return '<div class="liftTabs">'+tabs.map(k => btn(esc(t(k)),action,k,"",'aria-pressed="'+(active===k)+'"')).join("")+"</div>";
}
export const barOptions = () => ({barKg:state.barKg ?? 20,available:state.plateInventory});
export function groupedDays(rows) {
  const result = new Map();
  for (const s of rows) {
    if (!result.has(s.date)) result.set(s.date,[]);
    result.get(s.date).push(s);
  }
  return [...result];
}
