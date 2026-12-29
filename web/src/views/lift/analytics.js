import { effects, live } from "../../core/context.js";
import { btn, esc } from "../../core/dom.js";
import { liftExLabel, metricName, muscleLabel, t, unitLabel } from "../../core/i18n.js";
import { bodyHistory, isWarmup, liftTags, localDay, offsetDay } from "../../core/rules.js";
import { deltaPill, liftChart, metricLabel, metricValue, strengthMetrics } from "./charts.js";
import {
  displayWeight, groupedDays, guardLift, lift, liftLibrary, muscles, openLift, options,
  subTabs, units
} from "./state.js";

function breakdown(rows,today) {
  const start = offsetDay(today,1-lift.breakdownDays), counts = new Map(Object.keys(muscles).filter(k=>k!=="Cardio").map(k=>[k,0]));
  const tags = {push:0,pull:0,squat:0,hinge:0};
  let total=0, known=0;
  for (const s of rows) if (s.date>=start) {
    total++;
    const cat = counts.has(s.category) ? s.category : "Unclassified";
    counts.set(cat,(counts.get(cat) || 0)+1);
    const inferred = liftTags(s.exercise);
    const moves = Object.keys(tags).filter(t=>s.tags?.includes(t) || inferred.includes(t));
    if (moves.length) known++;
    for (const t of moves) tags[t]++;
  }
  const max = Math.max(1,...counts.values());
  const ratio = (label,a,b)=>a+b ? `<span class="ratioPill">${esc(label)} ${a}:${b}</span>` : "";
  return `<div class="segRange">${[7,30,90].map(n=>btn(esc(t("{n}d",{n})),"breakdownDays",n,"",'aria-pressed="'+(n===lift.breakdownDays)+'"')).join("")}</div>
    <b>${start} – ${today}</b><p>${esc(t("{n} strength sets · Excludes marked warmups",{n:total}))}</p>
    <div class="breakdownList">${[...counts].map(([cat,n])=>`<div class="breakdownRow"><span>${esc(muscleLabel(cat))}</span>
      <div class="breakdownTrack"><span class="breakdownFill" style="width:${100*n/max}%;background:${muscles[cat] || "var(--muted)"}"></span></div><b>${n}</b></div>`).join("")}</div>
    <small>${esc(t("{known}/{total} sets classified by movement",{known,total}))}</small>${known && known>=.8*total ?
      `<div class="ratioRow">${ratio(t("Push:Pull"),tags.push,tags.pull)+ratio(t("Quad:Hinge"),tags.squat,tags.hinge)}</div>` : ""}`;
}

function bigLifts(rows,today) {
  const since = offsetDay(today,-30);
  const bw = bodyHistory(live.events).find(e=>e.date>=since && e.date<=today && e.meta.unit==="kg" && Number.isFinite(e.meta.value) && e.meta.value>0)?.meta.value;
  const names = ["Back Squat","Zercher Squat","Flat Barbell Bench Press","Deadlift","Pull-Up"];
  const groups = new Map();
  for (const s of rows) {
    if (!groups.has(s.exercise)) groups.set(s.exercise,[]);
    groups.get(s.exercise).push(s);
  }
  const rank = n => names.includes(n) ? names.indexOf(n) : 5;
  const lifts = [...groups].sort(([a,x],[b,y])=>rank(a)-rank(b) || y.length-x.length).slice(0,5);
  const pr = s=>live.trophies.has(s.id);
  if (!lifts.length) return `<p>${esc(t("No working sets yet"))}</p>`;
  return `<h3>${esc(t("Latest Brzycki e1RM"))}</h3><div class="bigLifts">`+lifts.map(([name,sets])=>{
    const days = groupedDays(sets).map(([d,list])=>[d,metricValue(list,strengthMetrics[0])]).filter(([,n])=>n);
    const [date,n] = days.at(-1) || [sets.at(-1).date,null];
    const recent = days.filter(([d])=>d>since), diff = n-recent[0]?.[1];
    return btn(`<span><b>${esc(liftExLabel(name))}</b><br><small>${esc(date)} · ${n ? esc(metricLabel(n,"")) : "—"}</small></span>
      <span>${n && bw ? `<span class="bwPill">${(n/bw).toFixed(2)}×BW</span>` : ""}
      ${recent.length>1 ? "Δ30d "+deltaPill(diff,displayWeight(diff)+" "+unitLabel(units())) : ""} <span style="white-space:nowrap">🏆&nbsp;${sets.filter(pr).length}</span></span>`,"openExercise",name,"bigLiftRow");
  }).join("")+`</div><h3>${esc(t("Recent PRs"))}</h3><div class="recentPRs">`+(rows.filter(pr).slice(-3).reverse().map(s=>
    btn(`<span>${esc(liftExLabel(s.exercise))}<br><small>${esc(s.date)} · ${s.weightKg==null ? "—" : displayWeight(s.weightKg)+" "+esc(unitLabel(units()))} × ${esc(s.reps)}</small></span>
      <b class="prBadge">${esc(live.trophies.get(s.id))} PR</b>`,"prHistory",s.exercise,"listRow")).join("") || esc(t("No PRs yet")))+"</div>";
}

export function analysisSheet() {
  const tabs = subTabs(lift.analysisTab,"analysisTab",["VOLUME","BREAKDOWN","LIFTS"]);
  const today = localDay(), sets = live.sets.filter(s=>s.reps && !isWarmup(s) && s.date<=today);
  if (lift.analysisTab!=="VOLUME") return effects.sheet(t("Analysis"),tabs+(lift.analysisTab==="LIFTS" ? bigLifts : breakdown)(sets,today));
  const library = new Map(liftLibrary().map(ex => [ex.exercise,ex.category]));
  const rows = sets.filter(s => lift.analysisFilter==="All" || library.get(s.exercise)===lift.analysisFilter);
  const metric = "Volume Per Workout";
  effects.sheet(metricName(metric),tabs+`<label>${esc(t("Category"))}<select id="analysisFilter">${options(["All",...Object.keys(muscles)],lift.analysisFilter,muscleLabel)}</select></label>`+
    liftChart(groupedDays(rows).map(([d,sets]) => [d,metricValue(sets,metric)]),metric,"analysisRange"));
}

export const analysisActions = {
  analysis() { lift.analysisTab="VOLUME"; lift.analysisFilter="All"; lift.chartRange="all"; analysisSheet(); },
  analysisTab(tab) { lift.analysisTab=tab; analysisSheet(); },
  breakdownDays(n) { lift.breakdownDays=+n; analysisSheet(); },
  prHistory(name) { guardLift(); openLift(name,"HISTORY"); },
  analysisRange(span) { lift.chartRange=span; analysisSheet(); },
};
