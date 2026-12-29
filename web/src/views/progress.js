import { effects, live, navigation, practice, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, esc, icon, ratingScale } from "../core/dom.js";
import { countLabel, dateLocale, habitField, shortDateLabel, t, tKey } from "../core/i18n.js";
import { calendarX, recoveryPath } from "../core/lift-tools.js";
import { safetyAcknowledgment, uid } from "../core/model.js";
import { aggregateDays, checkInLimit, localDay, offsetDay, planToday, progressWindow } from "../core/rules.js";
import { canChooseSessions } from "../core/session.js";
import { context, newEvent, record, savePrefs, undoRecords } from "../core/store.js";
import { nativeBridge } from "../io/native.js";
import { deltaPill } from "./lift/charts.js";
import { limitStatus, pauseCard, todayActions, urgentGuidance } from "./today.js";

let progressFilter = "All";
function dayBreakdown(days,date) {
  const d = days[date] || {};
  const items = ["moves","sessions","sets","habits","assessments"].filter(k => d[k]).map(k => countLabel(d[k],k.slice(0,-1)));
  if (d.volume) items.push(+d.volume.toFixed(2)+" kg");
  if (d.recoveryDebt) items.push(t("Recovery due"));
  return [date,...(items.length ? items : [t("No activity")])].join(" · ");
}

function inspectDay(days,date) {
  return '<span class="riskPill">'+esc(dayBreakdown(days,date))+'</span>'+
    (days[date]?.recoveryDebt && canChooseSessions() ?
      btn(esc(t("Start ›")),"choose","squat","chip") : "");
}

export function pillars(days,monday,today) {
  const week = Array.from({length:7},(_,i)=>{
    const date = offsetDay(monday,i);
    return date<=today && days[date] || {};
  });
  const ski = (Date.parse(state.skiDate)-Date.parse(today))/86400000;
  const last = state.sportPacks?.ski && ski>=-7 ? ["Ski",7," · "+(ski>0 ? t("{n}d",{n:ski}) : t("Après"))] : ["Desk",4];
  return '<div class="pillarGrid">'+[["Lift",3],["Cardio",2],["Mobility",5],last].map(([name,target,extra=""])=>{
    const n = week.reduce((sum,d)=>sum+Number(d[name.toLowerCase()] || 0),0);
    const on = i=>extra ? week[i].ski : i<n;
    return `<div class="pillarCard"><div class="pillarTop"><b>${esc(t(name))+esc(extra)}</b><span>${esc(extra ? countLabel(n,"session") : n+"/"+target)}</span></div>
      <div class="pillarSegs"${extra ? ` title="${esc(t("Ski days · Mon–Sun"))}"` : ""}>${Array.from({length:target},(_,i)=>`<i class="pillarSeg${on(i) ? " on" : ""}"></i>`).join("")}</div></div>`;
  }).join("")+"</div>";
}

function heatmap(days = aggregateDays(state.events,state.sets,progressFilter)) {
  const today = localDay();
  const stats = progressWindow(days,today);
  const {monday,start} = stats;
  const cells = [];
  let month = "";
  for (let w = 0; w < 53; w++) {
    const week = offsetDay(start,7*w), x = 2+w*16;
    const label = new Date(week).toLocaleString(dateLocale(),{month:"short",timeZone:"UTC"});
    if (label !== month && w < 52) cells.push(`<text x="${x}" y="11">${esc(label)}</text>`);
    month = label;
    for (let i = 0; i < 7; i++) {
      const date = offsetDay(week,i), y = 20+i*16;
      const d = days[date];
      const attrs = date > today ? 'opacity=".35"' : `role="button" tabindex="${date === navigation.selectedDate ? 0 : -1}"
        data-action="day" data-value="${date}" aria-label="${esc(dayBreakdown(days,date))}"`;
      cells.push(`<g ${attrs} class="${date === today ? "now" : ""} ${date === navigation.selectedDate ? "picked" : ""}">
        <rect x="${x}" y="${y}" width="13" height="13" rx="3" class="l${d?.level || 0}"/>
        ${d?.recoveryDebt ? `<circle cx="${x+9}" cy="${y+4}" r="3" fill="var(--amber)"/>` : ""}</g>`);
    }
  }
  return `<b>${esc(t("This week"))}</b>${pillars(days,monday,today)}
    <div class="row spread"><b>${esc(t("Run · {n}d",{n:stats.run}))}</b><small>${esc(t("{n} active",{n:stats.activeDays}))}</small></div>
    <div class="row wrap">${["All","Back","Desk","Ski","Lift","Habits"].map(k =>
    btn(esc(tKey("filter."+k,k)),"filter",k,"chip",`aria-pressed="${progressFilter === k}"`)).join("")}</div>
    <div class="heatWrap"><div class="heatRail"><span>${esc(t("Mon"))}</span><span>${esc(t("Wed"))}</span><span>${esc(t("Fri"))}</span><span>${esc(t("Sun"))}</span></div>
      <div class="gridScroll"><svg class="heat" style="width:850px" viewBox="0 0 850 138" aria-label="${esc(t("53 weeks of activity"))}">${cells.join("")}</svg></div></div>
    ${stats.activeDays ? `<div class="row spread"><small><i class="dot"></i> ${esc(t("Recovery due"))}</small><small>${esc(t("Less"))} ${[0,1,2,3,4].map(i => `<em class="swatch l${i}"></em>`).join("")} ${esc(t("More"))}</small></div>` : ""}
    <div id="breakdown" aria-live="polite">${stats.activeDays ? inspectDay(days,navigation.selectedDate) : ""}</div>`;
}

export function scrollGrid() {
  const scroller = $(".gridScroll");
  scroller.scrollLeft = scroller.scrollWidth;
}
document.addEventListener("keydown",e => {
  if (!e.target.matches(".heat g")) return;
  const delta = {ArrowUp:-1,ArrowDown:1,ArrowLeft:-7,ArrowRight:7}[e.key];
  if (!delta && !["Enter"," "].includes(e.key)) return;
  e.preventDefault();
  const date = offsetDay(e.target.dataset.value,delta || 0);
  const cell = $(`.heat [data-value="${date}"]`);
  if (cell) { progressActions.day(date,cell); cell.focus(); }
});
// Horizontal tangents keep interpolation within each pair of observations.
export function trend(title,read,limit) {
  const end = localDay(), start = offsetDay(end,-29);
  const points = state.assessments.filter(a=>a.date>=start && a.date<=end).map(a=>[a.date,read(a)]).filter(p=>Number.isFinite(p[1]));
  const high = limit || Math.max(1,...points.map(p => p[1]));
  const xy = points.map(([d,n])=>[calendarX(d,start,end,10,280),82-70*n/high,d]);
  const diff = points.length>1 ? +(points.at(-1)[1]-points[0][1]).toFixed(2) : null;
  return `<div><b>${title}</b> · ${points.at(-1)?.[1] ?? "—"}${diff===null ? "" : deltaPill(diff,diff,!!limit)}${points.length ? `<svg class="trend" style="color:var(--teal)" viewBox="0 0 300 100" role="img" aria-label="${title}">
    <path d="M10 12H290M10 47H290M10 82H290" stroke="var(--line)"/>
    <path d="${recoveryPath(xy)}" stroke="currentColor" fill="none" stroke-width="2"/>
    ${xy.map(([x,y],i) => `<circle cx="${x}" cy="${y}" r="4" fill="var(--teal)"><title>${esc(points[i].join(" · "))}</title></circle>`).join("")}
    </svg><small>${start} – ${end}</small>` : ""}</div>`;
}

export function benchmark() {
  const metrics = [["hipFlexor","Cm",t("Lift · cm")],["hamstringDeg","",t("Hamstring · °")],["coreControl","Sec",t("Bird-Dog · s")]];
  const pair = (a,[key,unit])=>[a[key]?.["left"+unit],a[key]?.["right"+unit]];
  const full = (a,m)=>pair(a,m).every(Number.isFinite);
  const today = localDay(), rows = state.assessments.filter(a=>a.date<=today && metrics.some(m=>full(a,m)));
  if (rows.length<3) return trend(t("Mean lift · cm"),a=>full(a,metrics[0]) ? (a.hipFlexor.leftCm+a.hipFlexor.rightCm)/2 : null);
  return `<div class="symList"><b>${esc(t("Left / Right"))}</b>`+metrics.map(m=>{
    const a = rows.findLast(a=>full(a,m));
    if (!a) return "";
    const [l,r] = pair(a,m);
    const bar = (side,v)=>`<div class="sym${side}"><i class="symBar${v<Math.max(l,r) ? " lag" : ""}" style="width:${100*v/(Math.max(l,r)||1)}%"></i></div>`;
    return `<div class="symRow"><div class="symHead"><b>${esc(m[2])}</b><small>${esc(a.date)}</small></div>
      <div class="symTrack">${bar("Left",l)}<i class="symAxis"></i>${bar("Right",r)}</div>
      <div class="symHead"><span>${esc(t("L "))}${l}</span><span>${esc(t("R "))}${r}</span></div></div>`;
  }).join("")+"</div>";
}

export function phaseRail() {
  return '<div class="phaseRail">'+DATA.weeks.map(({days:[a,b]},i)=>
    `<div class="phaseWeek"><b>${esc(t("W{n}",{n:i+1}))}</b><div class="phaseNodes">${Array.from({length:b-a+1},(_,j)=>{
      const n=a+j, done=state.completedDays[n], curr=n===state.currentDay;
      const mode=done==="gentle" ? "gentle" : done ? "std" : "";
      const modeLabel = mode==="std" ? t("standard") : mode ? t(mode) : "";
      return btn(n,"programDay",n,"phaseNode "+mode+(curr ? " curr" : ""),
        `aria-label="${esc(t("Day {n} {mode}",{n,mode:modeLabel}))}" aria-current="${curr}"`);
    }).join("")}</div></div>`).join("")+"</div>";
}
const flagLabels = new Map([["radiating_leg_pain","Radiating pain"],["numbness_tingling","Numbness"],["weakness","Weakness"]]);
const flagText = k => t(flagLabels.get(k) || k);
function activeFlags() {
  const flags=context().latestAssessment?.redFlags;
  return flags===true ? ["Unspecified red flag"] : Array.isArray(flags) ? flags : [];
}

export function checkIn(flags=activeFlags()) {
  const score = (name,label) => ratingScale(name,label,t("None"),t("Severe"),true);
  const pair = (name,label) => ["Left","Right"].map(side => `<label>${esc(t(side))} · ${esc(label)}<input type="number" min="0" step="any" name="${name+side}"></label>`).join("");
  const chips = (name,label,list,prefix="") => `<fieldset><legend>${esc(label)}</legend><div class="triggerChips">
    <input type="hidden" name="${name}" value="${list[0]}">${list.map((v,i)=>btn(esc(v ? (prefix ? tKey(prefix+v,v.replace("_"," ")) : v) : "—"),"trigger",v,"chip",'aria-pressed="'+(!i)+'"')).join("")}</div></fieldset>`;
  const a = context().latestAssessment;
  const logged = a?.date===localDay(), review = flags.length>0;
  const header = review ? `<details open><summary hidden>${esc(t("Check-in"))}</summary><h2>${esc(t("Check-in"))}</h2>` :
    logged ? `<details><summary>${esc(t("Soreness {pain}/5 · Stiffness {stiffness}/5",{pain:a.backPain ?? "—",stiffness:a.morningStiffness ?? "—"}))}</summary>` : `<section><h2>${esc(t("Check-in"))}</h2>`;
  return `${header}<small>${esc(t("Self-reported ratings, no medical clearance."))}</small><form id="checkIn">
    ${score("backPain",t("Soreness (0–5)"))+score("morningStiffness",t("Stiffness (0–5)"))}
    <label>${esc(t("Notes"))}<textarea name="notes" rows="2" maxlength="4000"></textarea></label>
    <fieldset><legend>${esc(t("Safety · Red flags"))}</legend><div class="row wrap">${[...new Set([...flagLabels.keys(),...flags])].map(k =>
      `<label><input type="checkbox" name="flag" value="${esc(k)}"${flags.includes(k) ? " checked" : ""}> ${esc(flagText(k))}</label>`).join("")}</div>
      ${review ? `<input type="hidden" name="flagReview" value="${encodeURIComponent(JSON.stringify(safetyAcknowledgment(a)))}">
        <label><input type="checkbox" name="clearFlags"> ${esc(t("Confirm red flags have cleared"))}</label>` : ""}</fieldset>
    <details><summary>${esc(t("Optional mobility benchmarks"))}</summary>
      ${chips("trigger",t("Directional Trigger"),["none","extension","flexion","rotation","axial_load"],"trigger.")}
      <h3>${esc(t("Upright Hip-Flexor Benchmark"))}</h3>
      <div class="two">${pair("lift",t("Lift cm"))+pair("hold",t("Hold s"))}</div>
      ${chips("level",t("Level"),["","L0","L1","L2","L3"])}
      <label>${esc(t("Cramp · 0–3"))}<input type="number" name="cramp" min="0" max="3"></label>
      <h3>${esc(t("Modified Thomas Test"))}</h3>
      ${["Left","Right"].map(side=>chips("thomas"+side,t(side),["","flat","slight","tight"],"thomas.")).join("")}
      <h3>${esc(t("Active Hamstring Sweep (ASLR)"))}</h3><div class="two">${pair("ham",t("Hamstring °"))}</div>
      <h3>${esc(t("Core Anti-Rotation Hold"))}</h3><div class="two">${pair("dog",t("Bird-Dog s"))}</div>
    </details>
    <button class="primary wide">${esc(t("Save check-in"))}</button></form>${logged || review ? "</details>" : "</section>"}`;
}

export function backLedger(days) {
  const today = localDay(), start = offsetDay(today,-27);
  const x = d=>calendarX(d,start,today,30,270);
  const dates = Array.from({length:28},(_,i)=>offsetDay(start,i));
  const eligible = dates.filter(d=>days[d]?.eligible);
  const count = eligible.length ? t("{done} of {total} eligible days",{done:eligible.filter(d=>days[d].recovery).length,total:eligible.length}) : t("No eligible days");
  const points = state.assessments.filter(a=>a.date>=start && a.date<=today && Number.isFinite(a.backPain))
    .map(a=>[x(a.date),80-12*a.backPain,a.date,a]);
  const marks = new Map([["extension","▲ amber"],["flexion","▼ blue"],["rotation","◆ danger"],["axial_load","■ gold"],["none","● muted"]]);
  const keys = new Set();
  const dots = points.map(([cx,cy,date,a])=>{
    const [shape,color] = (marks.get(a.trigger) || "○ muted").split(" ");
    const label = marks.has(a.trigger) ? tKey("trigger."+a.trigger,a.trigger.replace("_"," ")) : tKey("trigger.unknown","unknown");
    if (a.trigger!=="none" && marks.has(a.trigger)) keys.add(`<span><b style="color:var(--${color})">${shape}</b> ${esc(label)}</span>`);
    return `<text x="${cx}" y="${cy+3}" text-anchor="middle" style="fill:var(--${color})"><title>${esc(date)} · ${a.backPain}/5 · ${esc(label)}</title>${shape}</text>`;
  }).join("");
  let baseline = 80;
  const lane = (k,label,color)=>{
    const max = Math.max(0,...dates.map(d=>days[d]?.[k] || 0));
    if (!max) return "";
    const y = baseline += 42;
    return `<text x="24" y="${y-26}">${esc(label)} · 0–${+max.toFixed(2)}</text><path d="M25 ${y}H305" stroke="var(--line)"/>`+
      dates.map(d=>{
        const n=days[d]?.[k], h=22*n/max;
        return n ? `<rect x="${x(d)-3}" y="${y-h}" height="${h}" width="6" fill="var(--${color})"><title>${d} · ${esc(label)} · ${+n.toFixed(2)}</title></rect>` : "";
      }).join("");
  };
  const bars = lane("axialKg",t("Axial kg"),"blue")+lane("tennis",t("Tennis min"),"amber");
  const recovery = dates.filter(d=>days[d]?.recovery).map(d=>`<circle cx="${x(d)}" cy="${baseline+12}" r="3" fill="var(--teal)"><title>${d} · ${esc(t("Recovery"))}</title></circle>`).join("");
  if (recovery) keys.add(`<span style="color:var(--teal)">● ${esc(t("Recovery"))}</span>`);
  return `<div class="backLedger"><div class="ledgerHead"><b>${esc(t("Back load · 28d"))}</b><span class="riskPill" title="${esc(t("Recovery"))}">${esc(count)}</span></div>
    ${dots || bars || recovery ? `<svg class="ledgerSvg" viewBox="0 0 310 ${baseline+(recovery ? 21 : 9)}" role="img" aria-label="${esc(t("Pain, load and recovery"))}" font-size="11" fill="var(--muted)">
      <text y="11">${esc(t("Soreness / 5"))}</text>${[0,1,2,3,4,5].map(n=>`<text x="8" y="${83-12*n}">${n}</text>`).join("")}
      <path d="M25 20H305M25 50H305M25 80H305" stroke="var(--line)"/>
      <path d="${recoveryPath(points)}" fill="none" stroke="var(--teal)" stroke-width="1.5"/>${dots+bars+recovery}</svg>
      ${keys.size ? `<small class="ledgerLegend">${[...keys].join("")}</small>` : ""}
      <small>${esc(t("Eligible days include axial lifts since tracking began or in the last 14 days."))}</small>
      <div class="row spread"><small>${esc(shortDateLabel(start))}</small><small>${esc(shortDateLabel(today))}</small></div>` : ""}</div>`;
}

export function progressView() {
  const habits = live.events.filter(e => e.k === "habit" && e.date === localDay());
  const days = aggregateDays(state.events,state.sets);
  const charts = backLedger(days)+benchmark();
  const ctx = context(), flags=activeFlags(), card=planToday(ctx)[0], locked=card.id==="safety";
  const limit = checkInLimit(ctx.latestAssessment,ctx.limitDecision,ctx.date);
  const limitNotice = limit?.choice ? limitStatus(limit) : (card.id==="pause" ? pauseCard() : "");
  const warning = flags.length ? `<h2>${esc(t("Stop training"))}</h2>${esc(t("Active red flags · {flags}. ",{flags:flags.map(flagText).join(", ")}))}${esc(urgentGuidance())}` :
    `<h2>${esc(t("Storage safety hold"))}</h2>${esc(t("History unavailable. Check in before training."))}`;
  const activity = `<section id="activity" class="bentoSpan">${heatmap(progressFilter==="All" ? days : undefined)}</section>`;
  return `<div class="bentoGrid">${locked ? `<section class="alert bentoSpan" role="alert">${warning}</section>` : limitNotice+activity}
    ${checkIn(flags)}${canChooseSessions() ? `<section><h2>${esc(t("Habits"))}</h2>${DATA.habits.map(h =>
      `<div class="row">${btn(`<span>${copy(habitField(h,"shortTitle") || habitField(h,"title"))}</span><b class="habitCheck">${icon("Check")}</b>`,"habit",h.id,"listRow",'aria-pressed="'+habits.some(e=>e.ref===h.id)+'"')}
        ${btn(icon("Info"),"habitInfo",h.id,"link",`aria-label="${esc(t("About {title}",{title:habitField(h,"title")}))}"`)}</div>`).join("")}</section>` : ""}
    ${locked ? activity : ""}<section class="two bentoSpan">${charts}</section>
    ${canChooseSessions() ? `<details><summary>${esc(t("30-day path"))}</summary>${phaseRail()}</details>` : ""}</div>`;
}
document.addEventListener("submit",async e => {
  if (e.target.id !== "checkIn") return;
  e.preventDefault();
  const f = new FormData(e.target);
  const redFlags=f.getAll("flag"), unconfirmed=!redFlags.length && !f.has("clearFlags");
  if (unconfirmed && activeFlags().length) {
    e.target.elements.clearFlags?.focus();
    return effects.toast(t("Confirm red flags have cleared"));
  }
  const num = k => f.get(k) ? +f.get(k) : null;
  const a = {scale:5,id:uid(),ts:new Date().toISOString(),date:localDay(),backPain:num("backPain"),morningStiffness:num("morningStiffness"),
    trigger:f.get("trigger"),redFlags,notes:f.get("notes").slice(0,4000).replace(/[\uD800-\uDBFF]$/,""),
    hipFlexor:{level:f.get("level"),leftCm:num("liftLeft"),rightCm:num("liftRight"),leftHoldSec:num("holdLeft"),rightHoldSec:num("holdRight"),crampScore:num("cramp")},
    thomasTest:{left:f.get("thomasLeft"),right:f.get("thomasRight")},hamstringDeg:{left:num("hamLeft"),right:num("hamRight")},
    coreControl:{move:"Bird-Dog",leftSec:num("dogLeft"),rightSec:num("dogRight")}};
  // Use the transaction guard if another tab might have flagged a previously clear form.
  try {
    const ack = !redFlags.length && f.has("clearFlags") ? JSON.parse(decodeURIComponent(f.get("flagReview") || "null")) : undefined;
    await record([newEvent("assess","lb",a.id,a)],[],null,null,unconfirmed,ack);
  } catch (err) {
    return effects.toast(["SafetyAlert","SafetyChanged"].includes(err.name) ? t("Review updated red flags") : t("Check-in could not be saved"));
  }
  practice.selection = practice.completed = null;
  effects.navigate("Today");
  // Keep the top of Today clear when a warning or choice needs attention.
  const first = planToday(context())[0];
  if (!first.caution && first.id!=="pause" && first.id!=="safety") effects.toast(t("Check-in saved"));
});
export const progressActions = {
  checkIn() {
    effects.navigate("Progress");
    const card = $("#checkIn").parentElement;
    if (card.matches("details")) card.open = true;
    card.tabIndex = -1;
    card.focus({preventScroll:true});
    card.scrollIntoView({block:"start"});
  },
  trigger(value,b) {
    $("input",b.parentElement).value=value;
    for (const el of b.parentElement.querySelectorAll("button")) el.setAttribute("aria-pressed",el===b);
  },
  filter(k) { progressFilter = k; $("#activity").innerHTML = heatmap(); scrollGrid(); },
  day(date,b) {
    const prior = $(".picked");
    if (prior) { prior.classList.remove("picked"); prior.setAttribute("tabindex","-1"); }
    navigation.selectedDate = date;
    b.classList.add("picked");
    b.setAttribute("tabindex","0");
    $("#breakdown").innerHTML = inspectDay(aggregateDays(state.events,state.sets,progressFilter),date);
  },
  habitInfo(id) {
    const h = DATA.habits.find(x => x.id === id);
    effects.sheet(habitField(h,"title"),`<p>${copy(habitField(h,"desc"))}</p>`);
  },
  async habit(id,b) {
    const done = live.events.filter(e => e.k === "habit" && e.ref === id && e.date === localDay());
    if (done.length) await undoRecords(done);
    else await record([newEvent("habit","lb",id)]);
    if (!b.isConnected) return;
    b.setAttribute("aria-pressed",!done.length); nativeBridge.haptic("tick");
    progressActions.filter(progressFilter);
  },
  programDay(n) { state.currentDay = +n; savePrefs("currentDay"); todayActions.choose("lb"); }
};
