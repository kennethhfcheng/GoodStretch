import { effects, live, practice, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, dialog, esc, icon } from "../core/dom.js";
import { cardTitle, exField, exName, rxLabel, t, tKey } from "../core/i18n.js";
import { checkInLimit, localDay } from "../core/rules.js";
import { activeSession, canChooseSessions, replayRound, celebrate, chooseCheckInLimit, finishMove, swipeCard } from "../core/session.js";
import { context, save, savePrefs, undoRecords } from "../core/store.js";
import { nativeBridge } from "../io/native.js";
import { autoView } from "../ui/auto-session.js";
import { stage } from "../ui/stage.js";
import { cancelTimer, startTimer } from "../ui/timers.js";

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

export function limitStatus(limit) {
  if (!limit?.choice) return "";
  const paused = limit.kind === "pause";
  const review = btn(esc(t("Review check-in")),"checkIn","","link");
  const accept = btn(esc(t("Accept")),"checkInLimit","accept","link");
  const ignore = btn(esc(t("Ignore")),"checkInLimit","ignore","link");
  const ignored = limit.choice === "ignore";
  const status = ignored ? t("Check-in limit ignored today") : paused ? t("Guided exercise paused") : t("Gentle routine today");
  return `<div class="limitStatus bentoSpan row spread"><b role="status" tabindex="-1">${esc(status)}</b>${ignored ? accept : ignore+review}</div>`;
}

function limitBanner(limit) {
  if (limit.choice) return "";
  const paused = limit.kind === "pause";
  const review = btn(esc(t("Review check-in")),"checkIn","","link");
  const accept = btn(esc(t("Accept")),"checkInLimit","accept","primary");
  const ignore = btn(esc(t("Ignore")),"checkInLimit","ignore","");
  const message = paused ? t("Your last check-in reported high pain or stiffness. Stop exercising and consult a qualified healthcare professional before resuming.") :
    t("Your check-in limits suggestions to a shorter routine. Stop if you feel pain.");
  return `<section class="alert limitPrompt" role="${paused ? "alert" : "region"}" aria-label="${esc(t("Check-in"))}">${paused ? `<h2>${esc(t("Guided exercise paused"))}</h2>` : ""}
    <p>${esc(message)}</p><small>${esc(t("Ignore restores your usual routine for today."))}</small>
    <div class="row wrap">${accept+ignore+review}</div></section>`;
}

export function pauseCard(standalone = false) {
  const ctx = context();
  const limit = checkInLimit(ctx.latestAssessment,ctx.limitDecision,ctx.date);
  if (limit?.choice === "accept") {
    if (!standalone) return "";
    return `<section><h2>${esc(t("Rest"))}</h2><div class="row wrap">${btn(esc(t("Progress")),"nav","Progress","primary")}${btn(esc(t("Lift")),"nav","Lift")}</div></section>`;
  }
  return `<section class="alert bentoSpan" role="alert"><h2>${esc(t("Guided exercise paused"))}</h2><p>${esc(t("Your last check-in reported high pain or stiffness. Stop exercising and consult a qualified healthcare professional before resuming."))}</p>${btn(esc(t("Review check-in")),"checkIn","")}</section>`;
}

export function trackingCard() {
  return `<section><h2>${esc(t("Tracking only"))}</h2><p>${esc(t("Guided sessions are off. Record a workout in Lift or review your check-ins and charts in Progress."))}</p>
    <div class="row wrap">${btn(esc(t("Lift")),"nav","Lift","primary")}${btn(esc(t("Progress")),"nav","Progress")}${btn(esc(t("Change mode")),"settings")}</div></section>`;
}

export function safetyCard(storageHold) {
  return `<section class="alert"><h2>${esc(storageHold ? t("Storage safety hold") : t("Safety alert"))}</h2>
    <p>${esc(storageHold ? t("History unavailable. Check in before training.") : urgentGuidance())}</p>
    <div class="row wrap">${btn(esc(t("Review check-in")),"checkIn","","primary")}</div></section>`;
}

export function kpis(items) {
  return '<div class="kpiGrid">'+items.map(([label,value]) => `<div><small>${esc(label)}</small><b>${esc(value)}</b></div>`).join("")+'</div>';
}

export function categoryPill(ex) {
  const color = ex.id[0]==="E" ? "teal" : ex.id[0]==="S" ? "amber" : "blue";
  return `<span class="riskPill" style="color:var(--${color});background:var(--${color}-soft)">${copy(exField(ex,"category"))}</span>`;
}

function completion(s,banner) {
  const last = live.today.events.filter(e=>e.k==="session" && (practice.completed ? e.meta?.key===practice.completed.key : e.src==="lb")).at(-1);
  const moves = live.today.events.filter(e=>e.k==="move" && e.meta?.key===last?.meta?.key);
  const day = practice.completed ? practice.completed.day : s.completedDay;
  const headline = day ? t("Day {n} complete — nice work!",{n:day}) : t("Routine complete — nice work!");
  const minutes = Math.max(1,Math.round((last?.meta?.seconds || moves.reduce((n,e)=>n+(e.meta?.seconds || 0),0))/60));
  return `<div class="today">${banner}<section class="celebrateCard">
    <div class="checkRing">${icon("Check")}</div><h2>${esc(headline)}</h2>
    <p>${esc(t("{n} moves · ~{minutes} min",{n:moves.length,minutes}))}</p>
    <div class="row">${btn(esc(t("Replay")),"replayDay","","chip")}${s.card?.caution ? btn(esc(t("Review check-in")),"checkIn","","primary") : btn(esc(t("Quick Routines")),"sessions","","primary")}</div>
  </section></div>`;
}

export function todayView() {
  const s = activeSession();
  if (s.id==="missing") return `<section><p>${esc(t("This routine is no longer available."))}</p>${btn(esc(t("Quick Routines")),"sessions","","primary")}</section>`;
  if (s.safety && s.id !== "pause") return s.id === "tracking" ? trackingCard() : safetyCard(s.storageHold);
  const {latestAssessment:latest,limitDecision,date} = context();
  const limit = checkInLimit(latest,limitDecision,date);
  const banner = limit ? limitBanner(limit) : "";
  if (s.id === "pause") return state.safetyAck?.mode === "tracking_only" ? (pauseCard() || trackingCard()) : `<div class="today">${banner || pauseCard(true)}</div>`;
  if (practice.auto) return autoView(s);
  if (s.completedDay || practice.completed?.date===localDay()) return completion(s,banner);
  const {card,moves,move,index,checked,variant,complete} = s;
  const ex = DATA.exercises[move.id];
  const restSec = Number.isFinite(move.rest) ? move.rest : (ex.defaultRest ?? 0);
  const restBtn = restSec > 0 ? btn(esc(t("Rest {n}s",{n:restSec})),"timer",restSec,"chip",'data-purpose="rest"') : "";
  const bilateral = /\/side/i.test(move.rx || "");
  const sideBar = bilateral ? `<div class="sideToggle" role="group" aria-label="${esc(t("Active side"))}">${btn(esc(t("Left")),"side","L","chip",`aria-pressed="${practice.activeSide==="L"}"`)}${btn(esc(t("Right")),"side","R","chip",`aria-pressed="${practice.activeSide==="R"}"`)}</div>` : "";
  const check = latest?.date===localDay() ? t("Soreness {pain} · Stiffness {stiffness}",{pain:latest.backPain ?? "—",stiffness:latest.morningStiffness ?? "—"}) : t("Check in");
  const routine = card.src==="lb" && !card.gentle ? t("Daily Mobility") : cardTitle(card);
  return `<div class="today">
    ${banner}
    ${card.caution ? "" : `<div class="quickCheck row spread">${btn(esc(routine)+icon("ChevronRight"),"sessions","","routinePicker link")}
      ${canChooseSessions() ? btn(esc(t("Swipe")),"swipeBuilder","","",`aria-label="${esc(t("Swipe Builder"))}"`) : ""}
      ${btn(esc(check),"checkIn","","chip")}</div>`}
    <section class="player">
      <div class="row spread"><span class="muted">${esc(s.src==="custom" ? t("Custom routine") : t("Day {n} of 30",{n:s.dayNum}))} · ${index+1} / ${moves.length}</span></div>
      <div class="segments">${moves.map((m,i) => btn("","move",i,(checked[i] ? "checked " : "")+(i === index ? "current" : ""),
        `aria-label="${i+1}. ${esc(m.name || exName(m.id))}${checked[i] ? esc(t(", done")) : ""}"`)).join("")}</div>
      ${stage(move.id,variant,"motion",bilateral ? practice.activeSide : null,move.hold,!complete,move)}
      <div class="exercise"><h2>${esc(move.name || exName(move.id))}</h2><b class="rx">${compactRx(move)}</b></div>
      ${ex ? `<div class="cueArea"><p class="cue">${copy(exField(ex,"cueShort"))}</p></div>` :
        move.cue?.trim() ? `<div class="cueArea"><p class="cue">${esc(move.cue)}</p></div>` : ""}
      <div class="row spread wrap" style="margin:4px 0 4px">
        <div class="row tools" style="margin:0">${ex ? ["How to","Make it easier"].map(k => btn(esc(t(k)),"help",k,"link")).join("") :
          move.cue?.trim() ? btn(esc(t("How to")),"help","How to","link") : ""}</div>
        ${sideBar}
      </div>
      <div class="row timers">
        <div class="timerHold">
          ${btn(`<svg viewBox="0 0 56 56" aria-hidden="true"><circle class="holdTrack" cx="28" cy="28" r="24"/>
            <circle class="holdFill" cx="28" cy="28" r="24" stroke-dasharray="150.8"/></svg><span class="holdVal"></span>`,
            "timer",move.hold,"holdRing link",'id="timer" data-purpose="hold" style="padding:0"')}
          <span class="breathPill"><span class="breathDot"></span><b></b></span>
        </div>
        <div class="timerRest">${restBtn+btn(esc(t("+10s")),"extend",10,"chip","hidden")}</div>
      </div>
      <div class="actions">${btn(icon("ChevronLeft"),"jump",-1,"arrow",`aria-label="${esc(t("Previous move"))}"`)}
      ${complete ? btn(esc(t("Repeat round ↻")),"repeat","","primary") : btn(esc(t("Done ✓")),"done",s.key,"primary")}
      ${btn(icon("ChevronRight"),"jump",1,"arrow",`aria-label="${esc(t("Next move"))}"`)}</div>
    </section></div>`;
}

function shiftMove(dir) {
  for (const el of document.querySelectorAll(".player .stageWrap, .player .exercise")) {
    el.dataset.dir = dir > 0 ? "next" : "prev";
    el.classList.add("stageShift");
  }
}

export function jumpMove(delta) {
  const s = activeSession();
  if (s.safety || s.completedDay) return;
  practice.activeSide = "L";
  todayActions.move((s.index + delta + s.moves.length) % s.moves.length,null,delta);
}
let replaying = false;
export const todayActions = {
  async checkInLimit(choice) {
    try { await chooseCheckInLimit(choice); }
    catch { return effects.toast(t("Check-in choice could not be saved")); }
    effects.render();
    $(".limitStatus b")?.focus?.({preventScroll:true});
  },
  replayDay() {
    if (replaying) return;
    const prev = practice.completed;
    const id = !prev || prev.day ? "lb-done" : prev.id;
    if (id==="swipe") {
      const card = canChooseSessions() && swipeCard({...context(),swipeSession:prev.swipeSession});
      if (card) return todayActions.repeat(card);
      practice.completed = practice.selection = null;
      return effects.render();
    }
    practice.completed = null;
    practice.selection = id;
    return todayActions.repeat();
  },
  side(v) { practice.activeSide = v === "R" ? "R" : "L"; cancelTimer("timer"); effects.render(); },
  choose(id,button,cleared=false) {
    effects.hideToast();
    practice.missing=false;
    if (id!=="swipe") {
      state.swipeSession = null;
      if (!cleared) savePrefs("swipeSession");
    }
    practice.completed = null;
    practice.selection = id;
    practice.activeSide = "L";
    cancelTimer("timer");
    effects.navigate("Today");
  },
  async repeat(card) {
    if (replaying) return;
    const {safety,baseKey,id,moves} = card || activeSession();
    if (safety || !baseKey) return;
    effects.hideToast();
    let round = replayRound[baseKey] || 0;
    do { round++; } while (live.today.events.some(e=>e.k==="session" && e.meta?.key===`${baseKey}-r${round}`));
    if (id==="swipe") {
      if (round>99) return;
      const next = {...(card ? practice.completed.swipeSession : state.swipeSession),moves,baseKey,round};
      replaying = true;
      try { await save({training:true,guided:"standard",prefs:{swipeSession:next}}); }
      catch (err) {
        if (practice.selection==="swipe" && activeSession().id!=="swipe") practice.selection = null;
        if (err.name!=="AbortError") effects.toast(t(err.message));
        return effects.render();
      } finally { replaying = false; }
      practice.completed = null;
      practice.selection = "swipe";
      state.swipeSession = next;
    }
    replayRound[baseKey] = round;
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
    if (Number(i) !== s.index) shiftMove(delta ?? i-s.index);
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
    if (s.safety || s.completedDay || t?.meta?.purpose!=="hold" || t.endsAt<=Date.now()) return;
    return startTimer("timer",10+(t.endsAt-Date.now())/1000,t.started,t.meta);
  },
  async done(keyShown) {
    const s = activeSession();
    if (keyShown && keyShown!==s.key) return;
    if (practice.auto || s.safety || s.completedDay || s.complete) return;
    if (s.checked[s.index]) return jumpMove(1);
    const swipe = s.id==="swipe" && state.swipeSession;
    const result = await finishMove(s);
    if (!result) return;
    const {rows,left,day} = result;
    const {key,index,src} = s;
    practice.activeSide = "L";
    cancelTimer("timer");
    if (!left) celebrate(s);
    nativeBridge.haptic(left ? "tick" : "done");
    effects.render();
    if (left) {
      shiftMove(1);
      $(`.segments [data-value="${index}"]`)?.classList.add("justDone");
    }
    const message = !left ? t("Session complete ✓") : left===1 ? t("One move left") :
      left===Math.floor(s.moves.length/2) ? t("Halfway there") : "";
    if (message) effects.toast(message,async () => {
      const restore = {positions:{...state.positions,[key]:index}};
      if (!left && src === "lb" && !s.card.replayDay) restore.currentDay = day;
      if (swipe) restore.swipeSession = swipe;
      await undoRecords(rows,restore);
      if (swipe) replayRound[swipe.baseKey] = swipe.round || 0;
      practice.completed = null;
      practice.selection = s.id;
      effects.navigate("Today");
    });
  }
};
let touchStart;
document.addEventListener("touchstart",e => {
  touchStart = e.target.closest(".player") && !e.target.closest(".videoActive,iframe,.segments") ? e.touches[0] : null;
},{passive:true});
document.addEventListener("touchend",e => {
  if (!touchStart || dialog.open) return;
  const dx = e.changedTouches[0].clientX - touchStart.clientX;
  const dy = e.changedTouches[0].clientY - touchStart.clientY;
  if (Math.abs(dx) > 48 && Math.abs(dx) > 2*Math.abs(dy)) jumpMove(dx < 0 ? 1 : -1);
  touchStart = null;
},{passive:true});
