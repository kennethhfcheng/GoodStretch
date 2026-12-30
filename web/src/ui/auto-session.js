import { effects, navigation, practice, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, esc, icon } from "../core/dom.js";
import { exField, exName, rxLabel, t, tKey } from "../core/i18n.js";
import { validSafetyAck } from "../core/model.js";
import { prescription } from "../core/prescription.js";
import { localDay } from "../core/rules.js";
import { activeSession, celebrate, finishMove, motion } from "../core/session.js";
import { save, savePrefs } from "../core/store.js";
import { nativeBridge } from "../io/native.js";
import { audio } from "../io/audio.js";
import { autoMoveCueKeys, guideBreath, restCueKey, setCueKeys, voice } from "../io/voice.js";
import { stage } from "./stage.js";
import { cancelTimer, enableSound, playChime } from "./timers.js";

export function nextPhase({phase,set,side},p) {
  const active = (set,side="L") => ({phase:"active",set,side,seconds:p.activeSec});
  if (phase==="ready") return active(1);
  if (phase==="switch") return active(set,"R");
  if (phase==="rest") return active(set+1);
  if (p.bilateral && side==="L") return {phase:"switch",set,side:"R",seconds:3};
  if (set<p.sets) return {phase:"rest",set,side:"L",seconds:p.restSec};
  return {phase:"log"};
}

let pulse, ending;
function cue(done=false) {
  playChime(done);
  nativeBridge.haptic(done ? "done" : "tick");
}

export function stopAuto() {
  clearTimeout(pulse);
  ending = null;
  voice.stop();
  audio.setMusic(false);
  clearAuto();
}

function clearAuto() {
  if (!practice.auto) return;
  practice.auto = null;
  practice.activeSide = "L";
}

export function playCompletion() {
  clearTimeout(pulse);
  clearAuto();
  const finish = ending = () => {
    if (ending !== finish) return;
    ending = null;
    audio.setMusic(false,{fadeOut:2.2});
  };
  voice.play("complete",{delay:.5,onEnd:finish}).then(played => {
    if (!played) finish();
  });
}

function enter(a,step,keys,delay) {
  const now = Date.now();
  Object.assign(a,step,{
    remaining:step.seconds*1000,
    deadline:now+step.seconds*1000,
    pendingCue:a.paused ? keys : null,
    spokenMarks:new Set(),
    lastBreath:null,
    pendingBreath:null
  });
  // render() synchronously ticks Auto. Reserve the voice before that first tick.
  if (!a.paused && keys) voice.play(keys,{now,delay,deadline:a.phase==="switch" ? a.deadline : undefined});
  effects.render();
}

function moveTo(a,cursor,preview=true,delay=0) {
  if (cursor>=a.order.length) {
    stopAuto();
    effects.render();
    return;
  }
  voice.stop();
  a.cursor = cursor;
  a.index = a.order[cursor];
  const s = activeSession();
  if (!valid(a,s)) return autoActions.exitAuto();
  a.code = s.move.id;
  a.variant = s.variant;
  const p = prescription(s.move);
  const phase = preview ? "ready" : "active";
  const keys = autoMoveCueKeys({
    phase, moveId:s.move.id, cursor, total:a.order.length, bilateral:p.bilateral
  });
  enter(a,{phase,set:1,side:"L",seconds:preview ? 15 : p.activeSec},keys,delay);
}

function valid(a,s) {
  return navigation.page==="Today" && validSafetyAck(state.safetyAck) && !s.safety && !s.completedDay &&
    !s.complete && s.key===a.key && a.date===localDay() && s.index===a.index;
}
export function reconcileAuto() {
  const a = practice.auto;
  if (!a) return;
  const s = activeSession();
  if (!valid(a,s) || a.code!==s.move.id || a.variant!==s.variant) stopAuto();
}

async function advance(a) {
  const s = activeSession();
  if (!valid(a,s) || s.move.id!==a.code || s.variant!==a.variant) return autoActions.exitAuto();
  const p = prescription(s.move);
  const prevPhase = a.phase;
  const next = nextPhase(a,p);
  if (next.phase!=="log") {
    cue();
    const keys = next.phase==="switch" ? "switch_sides" :
      next.phase==="rest" ? restCueKey(next.seconds) :
      prevPhase==="ready" ? (p.bilateral ? "begin_left" : "begin") :
      prevPhase==="rest" ? setCueKeys(next.set,p.sets,p.bilateral) : null;
    enter(a,next,keys,.35);
    return;
  }
  a.saving = true;
  try {
    const result = s.checked[s.index] ? null : await finishMove(s);
    if (practice.auto!==a) return;
    if (!result && !s.checked[s.index]) return autoActions.exitAuto();
    if (!a.paused && !document.hidden) cue(true);
    if (result?.left===0) {
      if (!a.paused && !document.hidden) playCompletion();
      else stopAuto();
      celebrate(s);
      effects.render();
      return;
    }
    moveTo(a,a.cursor+1,true,.5);
  } catch (error) {
    if (practice.auto!==a) return;
    autoActions.exitAuto();
    if (error.name!=="AbortError") effects.toast(error.message);
  } finally {
    a.saving = false;
    if (practice.auto===a) syncAuto();
  }
}

function tick() {
  const a = practice.auto;
  if (!a || a.saving) return;
  if (document.hidden && !a.paused) return pauseAuto();
  const now = Date.now();
  const ms = a.paused ? a.remaining : Math.max(0,a.deadline-now);
  if (!ms && !a.paused) return advance(a);
  const n = Math.ceil(ms/1000);
  const elapsed = a.seconds-ms/1000;
  const label = $("#autoSeconds");
  if (!label) return;
  if (label.textContent!==String(n)) label.textContent=n;
  $(".autoArc").style.strokeDashoffset=100*(1-ms/(a.seconds*1000));
  const breath = a.paused ? t("Paused") : a.phase==="active" ? (elapsed%10<4 ? t("Inhale") : t("Exhale")) : "";
  const caption = $("#autoBreath");
  if (caption.textContent!==breath) caption.textContent=breath;
  if (!a.paused && a.phase==="active") {
    guideBreath(a,a.seconds,a.deadline,elapsed,now);
  }
  if (!a.paused) pulse=setTimeout(tick,Math.min(ms,100));
}

export function syncMusic() {
  if (ending && !document.hidden && state.zenMusic !== false) return;
  audio.setMusic(!!practice.auto && !practice.auto.paused && !document.hidden && state.zenMusic !== false);
}

export function syncAuto() {
  syncMusic();
  clearTimeout(pulse);
  if (!practice.auto) return;
  tick();
}

export function pauseAuto() {
  ending = null;
  audio.setMusic(false);
  const unstarted = voice.stop();
  const a = practice.auto;
  if (!a || a.paused) return;
  a.remaining = Math.max(0,a.deadline-Date.now());
  if (a.phase==="switch" && unstarted) a.pendingCue = "switch_sides";
  a.paused = true;
  effects.render();
}
document.addEventListener("visibilitychange",()=>{ if (document.hidden) pauseAuto(); });
window.addEventListener("pagehide",pauseAuto);

export const autoActions = {
  async startAuto() {
    const s = activeSession();
    if (practice.auto || document.hidden || s.safety || s.complete || s.completedDay || !validSafetyAck(state.safetyAck)) return;
    enableSound();
    ending = null;
    voice.unlock();
    cancelTimer("timer");
    await save({training:true,guided:s.gentle ? "shorter" : "standard"});
    const order = s.moves.map((_,i)=>(i+s.index)%s.moves.length).filter(i=>!s.checked[i]);
    if (practice.auto || document.hidden || !order.length || activeSession().key!==s.key || navigation.page!=="Today") return;
    const a = practice.auto = {date:localDay(),key:s.key,order,paused:false};
    moveTo(a,0,false);
    window.scrollTo(0,0);
  },
  pauseAuto() {
    const a = practice.auto;
    if (!a || a.saving || document.hidden) return;
    if (!a.paused) return pauseAuto();
    enableSound();
    voice.unlock();
    a.deadline=Date.now()+a.remaining;
    a.paused=false;
    if (a.pendingCue) {
      voice.play(a.pendingCue,{deadline:a.phase==="switch" ? a.deadline : undefined});
      a.pendingCue = null;
    }
    effects.render();
  },
  toggleMusic() {
    state.zenMusic = state.zenMusic === false;
    if (state.zenMusic) enableSound();
    syncMusic();
    savePrefs("zenMusic");
    effects.render();
  },
  toggleVoice() {
    state.voiceGuidance = state.voiceGuidance === false;
    if (!state.voiceGuidance) voice.stop();
    else voice.unlock();
    savePrefs("voiceGuidance");
    effects.render();
  },
  skipAuto() {
    const a = practice.auto;
    if (a && !a.saving) {
      if (a.phase==="ready") moveTo(a,a.cursor,false);
      else moveTo(a,a.cursor+1);
    }
  },
  prevAuto() {
    const a = practice.auto;
    if (a && !a.saving) moveTo(a,Math.max(0,a.cursor-1),false);
  },
  exitAuto() { stopAuto(); effects.render(); }
};

export function autoView(s) {
  const a = practice.auto, p = prescription(s.move);
  const side = p.bilateral ? a.side : null;
  const step = a.phase==="switch" ? t("Switch sides") : a.phase==="rest" ? t("Rest") :
    a.phase==="ready" ? t("Get ready") : t("Set {n} of {total}",{n:a.set,total:p.sets})+
      (side ? " · "+(side==="L" ? t("Left") : t("Right")) : "");
  const elapsed = a.seconds*1000-(a.paused ? a.remaining : a.deadline-Date.now());
  return `<div class="autoView" data-phase="${a.phase}" data-paused="${a.paused}">
    <div class="autoHeading" aria-live="polite"><small>${a.phase==="ready" ? esc(t("Next up · 15s")) : esc(t("Auto"))+" · "+(s.index+1)+" / "+s.moves.length}</small>
    <h2>${esc(exName(s.move.id))}</h2></div>
    ${stage(s.move.id,s.variant,"auto",side,s.move.hold)}
    ${motion?.has(s.move.id,s.variant) ? "" : `<small>${copy(rxLabel(s.move.rx))}</small>`}
    <div class="autoDial" style="--elapsed:-${Math.max(0,elapsed)}ms">
      <svg viewBox="0 0 240 240" aria-hidden="true"><circle class="autoAura" cx="120" cy="120" r="114"/>
      <circle class="autoTrack" cx="120" cy="120" r="102"/><circle class="autoArc" cx="120" cy="120" r="102" pathLength="100"/></svg>
      <div><span id="autoBreath"></span><div class="autoValue"><b id="autoSeconds"></b>${esc(tKey("s_unit","s"))}</div>
      <small>${esc(p.summaryText)}</small><strong>${esc(step)}</strong></div>
    </div>
    <div class="autoControls">${btn(esc(t("Prev")),"prevAuto","","",a.cursor ? "" : "disabled")}
      ${btn(icon(a.paused ? "Play" : "Pause")+esc(a.paused ? t("Resume") : t("Pause")),"pauseAuto","","primary")}
      ${btn(esc(t("Skip")),"skipAuto","","")}</div>
    <div class="autoFooter">
      ${btn(icon(state.voiceGuidance !== false ? "Volume" : "VolumeOff")+esc(t(state.voiceGuidance !== false ? "Voice on" : "Voice off")),"toggleVoice","","autoVoice",`aria-pressed="${state.voiceGuidance !== false}"`)}
      ${btn(icon("Music")+esc(state.zenMusic !== false ? t("Music on") : t("Music off")),"toggleMusic","","autoVoice",`aria-pressed="${state.zenMusic !== false}"`)}
      ${btn(esc(t("Exit Auto")),"exitAuto","","autoExit")}</div>
  </div>`;
}
