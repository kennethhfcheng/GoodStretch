import { effects, live, practice, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, dialog, esc, icon } from "../core/dom.js";
import { cardTitle, exField, exName, rxLabel, t, tKey } from "../core/i18n.js";
import { calendarX, recoveryPath } from "../core/lift-tools.js";
import { aggregateDays, computeRunStats, localDay, offsetDay } from "../core/rules.js";
import { activeSession, replayRound } from "../core/session.js";
import { context, newEvent, record, savePrefs, undoRecords } from "../core/store.js";
import { nativeBridge } from "../io/native.js";
import { sessionChoices } from "../ui/sheets.js";
import { stage, todayMode } from "../ui/stage.js";
import { cancelTimer, formatTime, startTimer } from "../ui/timers.js";
import { dateText } from "./lift/state.js";

let loggingMove = false;
function prescribedSeconds(m) {
  const rx = String(m.rx || "");
  const sets = +(rx.match(/^(\d+)/)?.[1] || 1);
  const sides = /\/side/i.test(rx) ? 2 : 1;
  const secMatch = rx.match(/×\s*(\d+)(?:[–-](\d+))?s/);
  if (secMatch) return sets * (m.hold > 0 ? m.hold : +secMatch[1]) * sides;
  const repMatch = rx.match(/×\s*(\d+)/);
  const lower = +(rx.match(/(\d+)s\s*(?:slow\s*)?(?:lower|eccentric)/i)?.[1] || 0);
  const perRep = Math.max(4,(m.hold || 2) + lower + 2);
  return sets * (repMatch ? +repMatch[1] * perRep : Math.max(15,m.hold || 30)) * sides;
}

export function compactRx(m) {
  const amount = m.rx.match(/^(\d+)(?: sets?)? × ([\d–]+s?)/);
  const rawDetail = ({tiny:"tiny",weighted:"weighted",gentle:"gentle",advanced:"last rep 5s","small-range":"small-range","half-height":"half-height","phase1-knee-20":"knee lever",
    "fingertip-wall":"fingertip wall","hover-60":"heel hovers","hover-75":"heel hovers"})[m.variant];
  const detail = rawDetail && tKey("variant."+m.variant,rawDetail);
  const secUnit = tKey("s_unit","s");
  const amtVal = amount && (amount[2].endsWith("s") ? amount[2].slice(0,-1)+secUnit : amount[2]);
  const actKey = ({E11:"lower",S01:"lower",U03:"open"})[m.id] || "hold";
  const summary = !amount ? copy(rxLabel(m.rx).split(" (")[0]) : amount[1]+"×"+amtVal+(m.rx.includes("/side") ? t("/side") : "")+(amount[2].endsWith("s") ? "" : ` · ${m.hold}${secUnit} ${tKey("rx."+actKey,actKey)}`);
  return detail ? summary+" · "+detail : summary;
}

export function urgentGuidance() {
  return t("Stop exercising. Seek emergency medical care for new bladder or bowel problems, loss of feeling around the groin or anus, or weakness/numbness in both legs. Consult a qualified healthcare professional for other concerning or worsening symptoms.");
}

export function pauseCard() {
  return `<section class="alert" role="alert"><h2>${esc(t("Guided exercise paused"))}</h2><p>${esc(t("Your last check-in reported high pain or stiffness. Stop exercising and consult a qualified healthcare professional before resuming."))}</p>${btn(esc(t("Review check-in")),"nav","Progress")}</section>`;
}

export function trackingCard() {
  return `<section><h2>${esc(t("Tracking only"))}</h2><p>${esc(t("Guided sessions are off. Record a workout in Lift or review your check-ins and charts in Progress."))}</p>
    <div class="row wrap">${btn(esc(t("Lift")),"nav","Lift","primary")}${btn(esc(t("Progress")),"nav","Progress")}${btn(esc(t("Change mode")),"settings")}</div></section>`;
}

export function safetyCard(storageHold) {
  return `<section class="alert"><h2>${esc(storageHold ? t("Storage safety hold") : t("Safety alert"))}</h2>
    <p>${esc(storageHold ? t("Local history is temporarily unavailable. Training is paused until storage recovers or you restore a backup / log a fresh check-in.") : urgentGuidance())}</p>
    <div class="row wrap">${btn(esc(t("Review check-in")),"nav","Progress","primary")}${storageHold ? btn(esc(t("Data & Backups")),"files","","chip") : ""}</div></section>`;
}

export function kpis(items) {
  return '<div class="kpiGrid">'+items.map(([label,value]) => `<div><small>${esc(label)}</small><b>${esc(value)}</b></div>`).join("")+'</div>';
}

export function categoryPill(ex) {
  const color = ex.id[0]==="E" ? "teal" : ex.id[0]==="S" ? "amber" : "blue";
  return `<span class="riskPill" style="color:var(--${color});background:var(--${color}-soft)">${copy(exField(ex,"category"))}</span>`;
}

function recoveryRhythm(latest) {
  const pain = latest?.backPain ?? latest?.pain;
  if (!Number.isFinite(pain) || !latest.date) return "";
  const end = latest.date, start = offsetDay(end,-6);
  const days = new Map();
  for (const a of state.assessments) {
    const n = a.backPain ?? a.pain;
    if (a.date>=start && a.date<end && Number.isFinite(n)) days.set(a.date,n);
  }
  days.set(end,pain);
  const points = [...days].sort().map(([date,n])=>[calendarX(date,start,end,6,108),26-2*n,date]);
  const path = recoveryPath(points);
  const date = end===localDay() ? t("Today") : dateText(end);
  return `<div class="rhythm"><span><b>${esc(t("Recovery rhythm"))}</b>
    <small>${esc(t("{date} · Soreness {n}/10",{date,n:pain}))}</small></span>
    <svg viewBox="0 0 120 32" aria-hidden="true">
      <path d="M6 26H114" stroke="var(--line-strong)" stroke-dasharray="2 4"/>
      <path d="${path}" stroke="var(--teal-soft)" stroke-width="9"/>
      <path d="${path}" stroke="var(--teal)" stroke-width="2"/>
      ${points.map(([x,y],i)=>`<circle cx="${x}" cy="${y}" r="${i===points.length-1 ? 4 : 2}" fill="var(--${i===points.length-1 ? "amber" : "teal"})"/>`).join("")}
    </svg></div>`;
}

export function todayView() {
  const s = activeSession();
  if (s.safety) {
    practice.matMode = false;
    return s.id === "tracking" ? trackingCard() : s.id === "pause" ? pauseCard() : safetyCard(s.storageHold);
  }
  if (s.completedDay) {
    practice.matMode = false;
    const days = aggregateDays(state.events,state.sets), day = days[localDay()] || {};
    const moves = live.today.events.filter(e=>e.k==="move");
    const lastSess = live.today.events.filter(e=>e.k==="session" && e.src==="lb").at(-1);
    const seconds = lastSess?.meta?.seconds || moves.reduce((n,e)=>n+(e.meta?.seconds ?? e.meta?.hold ?? DATA.exercises[e.ref]?.defaultHold ?? 0),0);
    return `<div class="today"><section class="celebrateCard">
      <div class="checkRing">${icon("Check")}</div><h2>${esc(t("Day {n} complete ✓",{n:s.completedDay}))}</h2>
      ${kpis([[t("Moves"),moves.length],[t("Time"),formatTime(seconds)],[t("Run"),t("{n}d",{n:computeRunStats(days,localDay()).run})]])}
      <small>${esc(t("Est. session time"))}</small>
      ${day.axial && day.recovery ? `<p><span class="riskPill">${esc(t("Recovery Debt Cleared"))}</span></p>` : ""}
      <div class="row">${btn(esc(t("Review / Replay")),"choose","lb-done","chip wide")}</div></section>
      <section><div class="row spread"><h2>${esc(t("Up Next"))}</h2>${btn(esc(t("Quick Routines")),"sessions","","chip")}</div>
      ${sessionChoices(s.cards.slice(1)).map(c => btn(esc(cardTitle(c))+icon("ChevronRight"),"choose",c.id,"listRow")).join("")}</section></div>`;
  }
  const {cards,card,moves,move,index,checked,variant,complete} = s;
  const ex = DATA.exercises[move.id];
  const restSec = Number.isFinite(move.rest) ? move.rest : (ex.defaultRest ?? 0);
  const restBtn = restSec > 0 ? btn(esc(t("Rest {n}s",{n:restSec})),"timer",restSec,"chip",'data-purpose="rest"') : "";
  const bilateral = /\/side/i.test(move.rx || "");
  const sideBar = bilateral ? `<div class="sideToggle" role="group" aria-label="${esc(t("Active side"))}">${btn(esc(t("Left")),"side","L","chip",`aria-pressed="${practice.activeSide==="L"}"`)}${btn(esc(t("Right")),"side","R","chip",`aria-pressed="${practice.activeSide==="R"}"`)}</div>` : "";
  if (practice.matMode) {
    return `<div class="today matView">
      <div class="row spread matTop">${btn(esc(t("✕ Exit Mat")),"toggleMat","","chip")}<span class="muted mono">${index+1} / ${moves.length} · ${compactRx(move)}</span></div>
      <div class="segments">${moves.map((m,i) => btn("","move",i,(checked[i] ? "checked " : "")+(i === index ? "current" : ""),
        `aria-label="${i+1}. ${esc(exName(m.id))}${checked[i] ? esc(t(", done")) : ""}"`)).join("")}</div>
      ${stage(move.id,variant,todayMode,bilateral ? practice.activeSide : null,move.hold)}
      <div class="matMeta"><h2>${copy(exField(ex,"name"))}</h2><p class="cue">${copy(exField(ex,"cueShort"))}</p></div>
      <div class="matTimerRow">
        ${btn(`<span class="matClock holdVal"></span><span class="breathPill"><span class="breathDot"></span><b></b></span>`,"timer",move.hold,"matClockBtn link",'id="timer" data-purpose="hold"')}
        ${sideBar}
      </div>
      <div class="row wrap matQuick">${restBtn}${btn(esc(t("+10s")),"extend",10,"chip")}${btn(esc(t("How-to")),"help","How-to","chip")}${btn(esc(t("Easier")),"help","Easier","chip")}</div>
      <div class="actions">${btn(icon("ChevronLeft"),"jump",-1,"arrow",`aria-label="${esc(t("Previous move"))}"`)}
        ${complete ? btn(esc(t("Repeat round ↻")),"repeat","","primary") : btn(esc(t("Done ✓")),"done","","primary")}
        ${btn(icon("ChevronRight"),"jump",1,"arrow",`aria-label="${esc(t("Next move"))}"`)}</div>
    </div>`;
  }
  const choices = card.caution ? [card] : sessionChoices([{...card,id:s.id},...cards.filter(c=>c.src!=="lb" || card.src!=="lb")]);
  const latest = context().latestAssessment, checkedInToday = latest?.date === localDay();
  const rhythm = card.caution || complete ? "" : recoveryRhythm(latest);
  const quickCheck = `<div class="quickCheck row spread">${btn(esc(t("Quick Routines")),"sessions","","chip")}
    ${checkedInToday ? rhythm : btn(esc(t("Daily check-in ›")),"nav","Progress","link")}</div>`;
  return `<div class="today">
    ${card.caution ? `<section class="alert">${esc(t("Your check-in limits suggestions to a shorter routine. Stop if you feel pain."))} <button data-action="nav" data-value="Progress">${esc(t("Review check-in"))}</button></section>` : quickCheck}
    <div class="plans">${choices.map((c,i) => btn((i ? "" : icon("Play"))+esc(cardTitle(c)),"choose",c.id || s.id,"plan",`aria-pressed="${!i}"`)).join("")}</div>
    ${checkedInToday ? "" : rhythm}
    <section class="player">
      <div class="row spread">${categoryPill(ex)}<div class="row" style="gap:6px">${btn(esc(t("Mat Mode")),"toggleMat","","chip",`aria-label="${esc(t("Enter Mat Focus Mode"))}"`)}<span class="muted mono">${index+1} / ${moves.length}</span></div></div>
      <div class="segments">${moves.map((m,i) => btn("","move",i,(checked[i] ? "checked " : "")+(i === index ? "current" : ""),
        `aria-label="${i+1}. ${esc(exName(m.id))}${checked[i] ? esc(t(", done")) : ""}"`)).join("")}</div>
      ${stage(move.id,variant,todayMode,bilateral ? practice.activeSide : null,move.hold)}
      <div class="exercise"><h2>${copy(exField(ex,"name"))}</h2><b class="rx">${compactRx(move)}</b></div>
      <p class="cue">${copy(exField(ex,"cueShort"))}</p>
      <div class="row spread wrap" style="margin:2px 0 4px">
        <div class="row tools" style="margin:0 0 0 -8px">${["How-to","Easier","Primer"].map(k => btn(esc(t(k)),"help",k,"link")).join("")}</div>
        ${sideBar}
      </div>
      <div class="row timers wrap">
        ${btn(`<svg viewBox="0 0 56 56" aria-hidden="true"><circle class="holdTrack" cx="28" cy="28" r="24"/>
          <circle class="holdFill" cx="28" cy="28" r="24" stroke-dasharray="150.8"/></svg><span class="holdVal"></span>`,
          "timer",move.hold,"holdRing link",'id="timer" data-purpose="hold" style="padding:0"')}
        <span class="breathPill"><span class="breathDot"></span><b></b></span>
        ${restBtn+btn(esc(t("+10s")),"extend",10,"chip")}</div>
      <div class="actions">${btn(icon("ChevronLeft"),"jump",-1,"arrow",`aria-label="${esc(t("Previous move"))}"`)}
      ${complete ? btn(esc(t("Repeat round ↻")),"repeat","","primary") : btn(esc(t("Done ✓")),"done","","primary")}
      ${btn(icon("ChevronRight"),"jump",1,"arrow",`aria-label="${esc(t("Next move"))}"`)}</div>
    </section></div>`;
}

export function jumpMove(delta) {
  const s = activeSession();
  if (s.safety || s.completedDay) return;
  practice.activeSide = "L";
  todayActions.move((s.index + delta + s.moves.length) % s.moves.length,null,delta);
}
export const todayActions = {
  toggleMat() { practice.matMode = !practice.matMode; effects.render(); window.scrollTo(0,0); },
  side(v) { practice.activeSide = v === "R" ? "R" : "L"; cancelTimer("timer"); effects.render(); },
  choose(id) {
    practice.selection = id;
    practice.activeSide = "L";
    cancelTimer("timer");
    effects.navigate("Today");
  },
  repeat() {
    const s = activeSession();
    if (s.safety || !s.baseKey) return;
    replayRound[s.baseKey] = (replayRound[s.baseKey] || 0) + 1;
    practice.activeSide = "L";
    cancelTimer("timer");
    effects.render();
  },
  move(i,_,delta) {
    const s = activeSession();
    if (!s.moves?.[i]) return;
    state.positions[s.key] = Number(i);
    practice.activeSide = "L";
    cancelTimer("timer");
    savePrefs("positions");
    nativeBridge.haptic("tick");
    effects.render();
    $(".player,.matView")?.classList.add((delta ?? i-s.index)>0 ? "slide-left" : "slide-right");
  },
  jump(n) { jumpMove(Number(n)); },
  timer(n,b) {
    const s = activeSession();
    if (s.safety || s.completedDay) return;
    const purpose = b?.dataset?.purpose === "rest" ? "rest" : "hold";
    const meta = {sessionId:s.id,key:s.key,moveId:s.move.id,index:s.index,variant:s.variant,date:localDay(),side:practice.activeSide,purpose};
    return startTimer("timer",b.id==="timer" && state.timer ? 0 : +n,Date.now(),meta);
  },
  extend() {
    const s = activeSession(), t = state.timer;
    if (s.safety || s.completedDay) return;
    const meta = t?.meta || {sessionId:s.id,key:s.key,moveId:s.move.id,index:s.index,variant:s.variant,date:localDay(),side:practice.activeSide,purpose:"hold"};
    return startTimer("timer",10+(t ? Math.max(0,t.endsAt-Date.now())/1000 : 0),t?.started,meta);
  },
  async done() {
    const s = activeSession();
    if (loggingMove || s.safety || s.completedDay || s.complete) return;
    const {move,src,index,key,checked,gentle} = s;
    const rows = [];
    if (!checked[index]) rows.push(newEvent("move",src,move.id,{key,index,hold:move.hold,seconds:prescribedSeconds(move)}));
    checked[index] = true;
    const complete = checked.every(Boolean);
    const day = state.currentDay, prefs = {};
    if (complete) {
      const totalSeconds = s.moves.reduce((sum,m) => sum + prescribedSeconds(m),0);
      rows.push(newEvent("session",src,s.id,{key,title:s.card.title,gentle,seconds:totalSeconds,day:src === "lb" ? s.dayNum : undefined}));
      if (src === "lb" && !s.card.replayDay) prefs.currentDay = Math.min(30,day+1);
    } else {
      let next = index;
      do { next = (next+1) % checked.length; } while (checked[next]);
      prefs.positions = {...state.positions,[key]:next};
    }
    loggingMove = true;
    try { await record(rows,[],prefs); }
    finally { loggingMove = false; }
    practice.activeSide = "L";
    cancelTimer("timer");
    if (complete) { practice.selection = null; practice.matMode = false; }
    nativeBridge.haptic(complete ? "done" : "tick");
    effects.render();
    if (!complete) $(".player,.matView")?.classList.add("slide-left");
    if (rows.length) effects.toast(complete ? t("Session complete ✓") : t("Move logged"),async () => {
      const restore = {positions:{...state.positions,[key]:index}};
      if (complete && src === "lb") restore.currentDay = day;
      await undoRecords(rows,restore);
      practice.selection = s.id;
      effects.navigate("Today");
    });
  }
};
let touchStart;
document.addEventListener("touchstart",e => {
  touchStart = e.target.closest(".player,.matView") && !e.target.closest(".videoActive,iframe") ? e.touches[0] : null;
},{passive:true});
document.addEventListener("touchend",e => {
  if (!touchStart || dialog.open) return;
  const dx = e.changedTouches[0].clientX - touchStart.clientX;
  const dy = e.changedTouches[0].clientY - touchStart.clientY;
  if (Math.abs(dx) > 48 && Math.abs(dx) > 2*Math.abs(dy)) jumpMove(dx < 0 ? 1 : -1);
  touchStart = null;
},{passive:true});
