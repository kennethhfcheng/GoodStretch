import { effects, navigation, practice, state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { $, btn, copy, dialog, esc, icon } from "../core/dom.js";
import { exName, rxLabel, t, tKey } from "../core/i18n.js";
import { validSafetyAck } from "../core/model.js";
import { prescription } from "../core/prescription.js";
import { localDay } from "../core/rules.js";
import { activeSession, celebrate, finishMove, motion } from "../core/session.js";
import { save, savePrefs } from "../core/store.js";
import { nativeBridge } from "../io/native.js";
import { audio } from "../io/audio.js";
import { autoMoveCueKeys, guideBreath, restCueKey, setCueKeys, voice, voicePhrase } from "../io/voice.js";
import { canEmbed, pauseEmbeds, stage, videoSpec } from "./stage.js";
import { cancelTimer, enableSound, playChime } from "./timers.js";

export function nextPhase({phase,set,side},p) {
  const active = (set,side="L") => ({phase:"active",set,side,seconds:p.activeSec});
  if (phase==="ready") return active(1);
  if (phase==="switch") return active(set,"R");
  if (phase==="rest") return active(set+1);
  if (p.bilateral && side==="L") return {phase:"switch",set,side:"R",seconds:7};
  if (set<p.sets) return p.restSec ? {phase:"rest",set,side:"L",seconds:p.restSec} : active(set+1);
  return {phase:"log"};
}

let pulse, ending, launch = 0;
function cue(done=false) {
  playChime(done);
  nativeBridge.haptic(done ? "done" : "tick");
}

export function cancelAutoLaunch() { launch++; }

export function stopAuto() {
  cancelAutoLaunch();
  clearTimeout(pulse);
  ending = null;
  voice.stop();
  audio.setMusic(false);
  clearAuto();
}

function clearAuto() {
  if (!practice.auto) return;
  if (practice.auto.youtube) pauseEmbeds();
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
  voice.stop();
  if (a.youtube) keys=null;
  const form = step.phase==="active" && [keys].flat().find(key => key?.startsWith("form_"));
  const text = form ? voicePhrase(form) : "";
  if (a.rotation) a.rotation.direction = undefined;
  Object.assign(a,step,{
    opening:keys,
    lastBreath:/\bexhale\b|呼氣/i.test(text) ? "exhale" :
      /\b(?:inhale|breathe in)\b|吸氣/i.test(text) ? "inhale" : undefined,
    remaining:step.seconds*1000,
    deadline:now+step.seconds*1000,
    pendingCue:a.paused ? keys : null,
    setupFailed:false,
    awaitingSetup:false,
    spokenMarks:new Set(),
    quietUntil:0,
    release:step.phase==="active" && !(a.bilateral && step.side==="L"),
    pendingBreath:null
  });
  // render() synchronously ticks Auto. Reserve the voice before that first tick.
  if (!a.paused && keys) playOpening(a,now,delay);
  effects.render();
}

function playOpening(a,now,delay) {
  const marks = a.spokenMarks;
  const current = () => practice.auto === a && !a.paused && marks === a.spokenMarks;
  a.awaitingSetup = a.phase==="ready" && state.voiceGuidance !== false;
  const failed = () => {
    if (current() && a.phase==="ready" && state.voiceGuidance !== false) pauseForSetup(a);
  };
  voice.play(a.opening,{now,delay,deadline:a.deadline,force:true,onError:failed}).then(played => {
    if (!current()) return;
    a.awaitingSetup = false;
    if (played === false) failed();
  });
}

function pauseForSetup(a) {
  a.setupFailed = true;
  pauseAuto();
}

function activeKeys(a) {
  if (!DATA.exercises[a.code]) return a.bilateral ? "begin_left" : "begin";
  return autoMoveCueKeys({phase:"active",moveId:a.code,variant:a.variant,bilateral:a.bilateral});
}

function youtube(s,move=s.move) {
  // The offline fallback must also keep counting without waiting for voice.
  return s.card.useYoutubeInAuto===true && !!(move.video || videoSpec(move.id,move===s.move ? s.variant : move.variant));
}
function prepare(s,order,cursor) {
  const move=s.moves[order[cursor]], next=s.moves[order[cursor+1]]?.id;
  if (DATA.exercises[move.id]) return voice.prepare(move.id,DATA.exercises[next] ? next : undefined);
}

function moveTo(a,cursor,preview=true,delay=0) {
  if (cursor>=a.order.length) {
    stopAuto();
    effects.render();
    return;
  }
  if (a.youtube && a.cursor!==cursor) pauseEmbeds();
  a.cursor = cursor;
  a.index = a.order[cursor];
  const s = activeSession();
  if (!valid(a,s)) return autoActions.exitAuto();
  a.code = s.move.id;
  a.variant = s.variant;
  const p = prescription(s.move);
  const phase = preview ? "ready" : "active";
  a.bilateral = p.bilateral;
  a.youtube = !a.local && youtube(s);
  if (!a.youtube) prepare(s,a.order,cursor);
  const keys = a.youtube || preview && !DATA.exercises[a.code] ? null : preview ? autoMoveCueKeys({
    phase, moveId:a.code, variant:a.variant, cursor, total:a.order.length
  }) : activeKeys(a);
  let seconds = preview ? 15 : p.activeSec;
  if (preview && keys?.length >= 2 && state.voiceGuidance !== false) {
    const duration = voice.cueDuration(keys[0]) + .46 + voice.cueDuration(keys[1]);
    // Some Cantonese pairs exceed even 17 s. Include the chime and the
    // same setup margin that the decoder checks before admitting a prefix.
    if (duration > 13) seconds = Math.max(17,Math.ceil(duration + delay + 1.5));
  }
  enter(a,{phase,set:1,side:"L",seconds},keys,delay);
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

// The next exercise can become ineligible before a sibling notification arrives.
// Keep the old cursor until the transaction succeeds, including Skip and Prev.
async function guardKneeHug(a,s,enterMove) {
  a.saving = true;
  try {
    await save({training:true,guided:s.gentle ? "shorter" : "standard",e03:true});
    if (practice.auto===a) enterMove();
  } catch (error) {
    if (practice.auto!==a) return;
    autoActions.exitAuto();
    if (error.name!=="AbortError") effects.toast(t(error.message));
  } finally {
    a.saving = false;
    if (practice.auto===a) syncAuto();
  }
}

function changeMove(a,cursor,preview=true,delay=0) {
  const s = activeSession();
  const go = () => moveTo(a,cursor,preview,delay);
  return s.moves?.[a.order[cursor]]?.id==="E03" ? guardKneeHug(a,s,go) : go();
}

async function advance(a) {
  const s = activeSession();
  if (!valid(a,s) || s.move.id!==a.code || s.variant!==a.variant) return autoActions.exitAuto();
  const p = prescription(s.move);
  const prevPhase = a.phase;
  const next = nextPhase(a,p);
  if (next.phase!=="log") {
    if (prevPhase==="ready" && a.code==="E03")
      return guardKneeHug(a,s,()=>{ cue(); enter(a,next,activeKeys(a),.35); });
    cue();
    const keys = next.phase==="switch" ? "switch_sides" :
      prevPhase==="switch" ? "switch_right" :
      next.phase==="rest" ? restCueKey(next.seconds) :
      prevPhase==="ready" ? activeKeys(a) :
      next.set>a.set ? setCueKeys(next.set,p.sets,p.bilateral,s.move.id) : null;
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
    await changeMove(a,a.cursor+1,true,.5);
  } catch (error) {
    if (practice.auto!==a) return;
    autoActions.exitAuto();
    if (error.name!=="AbortError") effects.toast(t(error.message));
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
  if (!ms && !a.paused) return a.awaitingSetup ? pauseForSetup(a) : advance(a);
  const n = Math.ceil(ms/1000);
  const elapsed = a.seconds-ms/1000;
  const label = $("#autoSeconds");
  if (!label) return;
  if (label.textContent!==String(n)) label.textContent=n;
  $(".autoArc").style.strokeDashoffset=100*(1-ms/(a.seconds*1000));
  const breath = a.paused ? t("Paused") : a.phase==="active" ? (elapsed%10<4 ? t("Inhale") : t("Exhale")) : "";
  const caption = $("#autoBreath");
  if (caption.textContent!==breath) caption.textContent=breath;
  if (!a.paused && !a.youtube && a.phase==="active") {
    guideBreath(a,a.seconds,a.deadline,elapsed,now);
  }
  if (!a.paused) pulse=setTimeout(tick,Math.min(ms,100));
}

export function syncMusic() {
  if (ending && !document.hidden && state.zenMusic !== false) return;
  audio.setMusic(!!practice.auto && !practice.auto.youtube && !practice.auto.paused && !document.hidden && state.zenMusic !== false);
}

export function syncAuto() {
  syncMusic();
  clearTimeout(pulse);
  if (!practice.auto) return;
  tick();
}

export function pauseAuto() {
  if (practice.auto?.youtube) pauseEmbeds();
  launch++;
  ending = null;
  audio.setMusic(false);
  const queued = voice.queued();
  const unstarted = voice.stop();
  const a = practice.auto;
  if (!a || a.paused) return;
  a.remaining = Math.max(0,a.deadline-Date.now());
  if (a.setupFailed) {
    a.pendingCue = [a.opening.at(-1)];
    a.remaining = a.seconds*1000;
  } else if (queued.includes("release")) {
    a.pendingCue = "release";
    a.spokenMarks.add("release");
  }
  else if (unstarted) a.pendingCue = a.opening;
  else if (queued.length) a.pendingCue = queued;
  a.spokenMarks = new Set(a.spokenMarks);
  a.pendingBreath = null;
  a.paused = true;
  effects.render();
}
document.addEventListener("visibilitychange",()=>{ if (document.hidden) pauseAuto(); });
window.addEventListener("pagehide",pauseAuto);
window.addEventListener("offline",()=>{
  const a=practice.auto;
  if (!a?.youtube) return;
  effects.render();
});

export function pendingOrder({moves=[],index,checked}) {
  return moves.map((_,i)=>(i+index)%moves.length).filter(i=>!checked[i]);
}

export const autoActions = {
  async startAuto() {
    const s = activeSession();
    if (practice.auto || document.hidden || s.safety || s.complete || s.completedDay || !validSafetyAck(state.safetyAck)) return;
    enableSound();
    ending = null;
    const token = ++launch;
    voice.unlock();
    cancelTimer("timer");
    const order = pendingOrder(s);
    if (!order.length) return;
    const video = youtube(s,s.moves[order[0]]);
    const prepared = video ? undefined : prepare(s,order,0);
    if (!video && state.zenMusic !== false) audio.prepareMusic();
    const options = () => [state.voiceLang,state.voiceGender,state.lang,state.figure].join();
    const selection = options();
    let timeout;
    try {
      await Promise.race([prepared,new Promise(resolve => { timeout = setTimeout(resolve,3000); })]);
    } finally { clearTimeout(timeout); }
    if (token!==launch || dialog.open) return;
    await save({training:true,guided:s.gentle ? "shorter" : "standard",e03:order.some(i=>s.moves[i].id==="E03")});
    const current = activeSession();
    if (dialog.open || token !== launch || current.index !== s.index || current.variant !== s.variant ||
        current.move?.id !== s.move.id || selection !== options()) return;
    if (practice.auto || document.hidden || current.key!==s.key || navigation.page!=="Today" ||
        current.moves.length!==s.moves.length || current.moves.some((move,i) =>
          move.id!==s.moves[i].id || current.checked[i]!==s.checked[i])) return;
    cancelTimer("timer");
    const a = practice.auto = {date:localDay(),key:s.key,order,paused:false};
    moveTo(a,0,true);
    window.scrollTo(0,0);
  },
  pauseAuto() {
    const a = practice.auto;
    if (!a || a.saving || document.hidden) return;
    if (!a.paused) return pauseAuto();
    enableSound();
    voice.unlock();
    const now = Date.now();
    if (a.pendingCue && state.voiceGuidance !== false) {
      const keys = [a.pendingCue].flat();
      const duration = keys.reduce((sum,key)=>sum+voice.cueDuration(key),.46*(keys.length-1));
      a.remaining = Math.max(a.remaining,Math.ceil((duration+.5)*1000));
    }
    a.deadline=now+a.remaining;
    a.paused=false;
    if (a.youtube) pauseEmbeds(null,true);
    a.setupFailed=false;
    if (a.pendingCue) {
      a.opening = a.pendingCue;
      playOpening(a,now,0);
      a.pendingCue = null;
    }
    effects.render();
  },
  localAuto() {
    const a=practice.auto;
    if (!a?.youtube) return;
    pauseEmbeds();
    a.local=true;
    a.youtube=false;
    prepare(activeSession(),a.order,a.cursor);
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
    if (!state.voiceGuidance) {
      voice.stop();
      if (practice.auto) practice.auto.awaitingSetup = practice.auto.setupFailed = false;
    }
    else {
      voice.unlock();
      if (DATA.exercises[practice.auto?.code]) voice.prepare(practice.auto.code);
    }
    savePrefs("voiceGuidance");
    effects.render();
  },
  skipAuto() {
    const a = practice.auto;
    if (a && !a.saving) {
      return a.phase==="ready" ? changeMove(a,a.cursor,false) : changeMove(a,a.cursor+1);
    }
  },
  prevAuto() {
    const a = practice.auto;
    if (a && !a.saving) return changeMove(a,Math.max(0,a.cursor-1),true);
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
    <div class="autoHeading" aria-live="polite"><small>${a.setupFailed ? esc(t("Voice unavailable. Resume to retry or turn voice off.")) :
      a.phase==="ready" ? esc(t("Next up · 15s").replace("15",a.seconds)) : esc(t("Auto"))+" · "+(s.index+1)+" / "+s.moves.length}</small>
    <h2>${esc(s.move.name || exName(s.move.id))}</h2></div>
    ${stage(s.move.id,s.variant,"auto",side,s.move.hold,false,s.move)}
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
      ${a.youtube ? btn(esc(canEmbed() ? t("YouTube audio · Use local") : t("Use local guidance")),"localAuto","","autoVoice") :
        btn(icon(state.voiceGuidance !== false ? "Volume" : "VolumeOff")+esc(t(state.voiceGuidance !== false ? "Voice on" : "Voice off")),"toggleVoice","","autoVoice",`aria-pressed="${state.voiceGuidance !== false}"`)+
        btn(icon("Music")+esc(state.zenMusic !== false ? t("Music on") : t("Music off")),"toggleMusic","","autoVoice",`aria-pressed="${state.zenMusic !== false}"`)}
      ${btn(esc(t("Exit Auto")),"exitAuto","","autoExit")}</div>
  </div>`;
}
