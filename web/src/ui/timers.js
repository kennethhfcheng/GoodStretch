import { effects, navigation, practice, state } from "../core/context.js";
import { $, btn, esc } from "../core/dom.js";
import { t, tKey } from "../core/i18n.js";
import { localDay, offsetDay, planToday } from "../core/rules.js";
import { activeSession } from "../core/session.js";
import { context, save, savePrefs } from "../core/store.js";
import { fitTime } from "../core/time.js";
import { nativeBridge } from "../io/native.js";
import { audio } from "../io/audio.js";
import { guideBreath, voice } from "../io/voice.js";

export function enableSound() {
  audio.unlock();
}

function tone(hz,delay=0) {
  const audioContext = audio.context;
  if (!audioContext || (audioContext.state !== "running" && !audio.resuming)) return;
  const at = audioContext.currentTime+delay;
  for (const [ratio,level,decay] of [[1,1,1.1],[2.003,.20,.72],[2.756,.045,.48]]) {
    const osc = audioContext.createOscillator(), gain = audioContext.createGain();
    osc.frequency.value = hz*ratio;
    gain.gain.setValueAtTime(.0001,at);
    gain.gain.linearRampToValueAtTime(.085*level,at+.020);
    gain.gain.exponentialRampToValueAtTime(.00001,at+.020+decay);
    osc.connect(gain).connect(audioContext.destination);
    osc.start(at); osc.stop(at+.020+decay);
  }
}

export function playChime(done=false) {
  tone(587.33);
  if (done) tone(880,.2);
}

export function playPrChime() { [587.33,739.99,880].forEach((hz,i)=>tone(hz,i*.11)); }

export function workoutTime() {
  const w = state.workoutClock;
  return w ? formatTime(Math.max(0,Math.floor(((w.end || Date.now())-w.start)/1000))) : "—";
}

export function formatTime(n) {
  return n >= 3600 ? fitTime(n) : Math.floor(n/60)+":"+String(n%60).padStart(2,"0");
}

export const slot = name => name==="timer" ? "hold" : "rest";

export function cancelNativeTimers(previous) {
  for (const name of ["timer","rest"]) if (previous[name]) nativeBridge.cancelTimer(slot(name),previous[name].gen);
}
let keepAwake, lastTick, pulse, timerStartSeq = 0, holdClock;
function matchesActiveMove(m) {
  if (!m || m.date !== localDay()) return false;
  const s = activeSession();
  if (s.safety || s.completedDay) return false;
  return s.key === m.key && s.index === m.index && s.move?.id === m.moveId && s.variant === m.variant;
}

export function cancelTimer(name) {
  if (name === "timer") {
    timerStartSeq++;
    holdClock = null;
    voice.stop();
  }
  const old = state[name];
  if (!old) return;
  nativeBridge.cancelTimer(slot(name),old.gen);
  state[name] = null;
  savePrefs(name);
}

export function cancelTimers() {
  cancelTimer("timer");
  cancelTimer("rest");
}

export async function startTimer(name,seconds,started=Date.now(),meta=null) {
  if (!(seconds>0)) { cancelTimer(name); return tickTimers(); }
  if (name==="timer") {
    if (practice.auto) return;
    effects.cancelAutoLaunch();
  }
  const seq = name === "timer" ? ++timerStartSeq : 0;
  if (name === "timer" && state.timer?.started !== started) voice.stop();
  enableSound();
  if (name === "timer" && meta?.purpose === "hold") {
    voice.unlock();
    if (meta.moveId && !meta.moveId.startsWith("custom:")) voice.prepare(meta.moveId);
  }
  const guided = name === "timer" && (meta?.key?.startsWith("g-") ? "shorter" : "standard");
  const e03 = name === "timer" && meta?.moveId === "E03";
  await save({training:true,guided,e03});
  if (name === "timer" && (seq !== timerStartSeq || !matchesActiveMove(meta) || (meta?.side && meta.side !== practice.activeSide))) return;
  const old = state[name];
  if (old) {
    nativeBridge.cancelTimer(slot(name),old.gen);
    state[name] = null;
  }
  const kind = slot(name), endsAt = Date.now()+Math.round(seconds*1000);
  const timerGen = state.timerGen ||= {};
  const gen = timerGen[kind] = (timerGen[kind] || 0)+1;
  const native = nativeBridge.scheduleTimer(kind,gen,endsAt,kind==="rest" && !!state.alarmClock);
  state[name] = meta ? {started,endsAt,gen,native,meta} : {started,endsAt,gen,native};
  tickTimers();
  try {
    await save({training:true,guided,e03,prefs:{[name]:state[name],timerGen}});
  } catch (err) {
    nativeBridge.cancelTimer(kind,gen);
    if (state[name]?.gen === gen) state[name] = null;
    tickTimers();
    throw err;
  }
  if (name === "timer" && (seq !== timerStartSeq || !matchesActiveMove(meta))) cancelTimer("timer");
}

export function reconcileTimerSession() {
  const t = state?.timer;
  if (!t) return;
  if (planToday(context())[0]?.id === "safety") { cancelTimer("timer"); return; }
  const m = t.meta;
  if (!m || m.date !== localDay()) { cancelTimer("timer"); return; }
  const prevSelection = practice.selection;
  if (!practice.selection && m.sessionId) practice.selection = m.sessionId;
  const s = activeSession();
  if (s.safety || s.completedDay || s.key !== m.key || s.index !== m.index || s.move?.id !== m.moveId || s.variant !== m.variant) {
    practice.selection = prevSelection;
    cancelTimer("timer");
    return;
  }
  if (m.side === "L" || m.side === "R") practice.activeSide = m.side;
}
let lastRestTxt = "";
export function tickTimers() {
  const now = Date.now();
  const remain = timerEntry => Math.ceil((timerEntry.endsAt-now)/1000);
  const fraction = timerEntry => Math.min(1,(timerEntry.endsAt-now)/Math.max(1,timerEntry.endsAt-(timerEntry.started || now)));
  for (const name of ["timer","rest"]) {
    const timerEntry = state[name];
    if (!timerEntry) continue;
    const sec = remain(timerEntry);
    if (sec<=0) {
      const kind = slot(name);
      const expiredMeta = name === "timer" ? timerEntry.meta : null;
      nativeBridge.cancelTimer(kind,timerEntry.gen ?? 0,status => {
        if (!timerEntry.native || !status.notifications || status[kind]?.generation===timerEntry.gen) {
          nativeBridge.haptic("done"); playChime(true);
        }
      });
      state[name] = null;
      savePrefs(name);
      if (expiredMeta?.purpose === "hold" && expiredMeta?.side === "L" && matchesActiveMove(expiredMeta)) {
        const s = activeSession();
        if (/\/side/i.test(s.move?.rx || "")) {
          practice.activeSide = "R";
          if (navigation.page === "Today") {
            voice.play("switch_right",{delay:.35});
            effects.toast(t("Left side done — switch to Right"));
            effects.render();
            return;
          }
        }
      }
    } else if (name==="timer" && sec<=3 && lastTick!==timerEntry.endsAt+":"+sec) {
      lastTick = timerEntry.endsAt+":"+sec;
      nativeBridge.haptic("tick");
    }
  }
  const timerEntry = state.timer, rest = state.rest, awake = !!(timerEntry || rest || practice.auto && !practice.auto.paused);
  if (awake !== keepAwake) {
    nativeBridge.setKeepScreenOn(awake);
    keepAwake = awake;
  }
  const extend = $('[data-action="extend"]');
  if (extend) extend.hidden = !(timerEntry?.meta?.purpose==="hold" && timerEntry.endsAt>now);
  const ring = $("#timer");
  if (ring) {
    ring.classList.toggle("timing",timerEntry?.meta?.purpose==="hold" && timerEntry.endsAt>now);
    const sec = timerEntry ? remain(timerEntry) : +ring.dataset.value;
    const hTxt = sec+tKey("s_unit","s");
    const valEl = $(".holdVal",ring);
    if (valEl && valEl.textContent !== hTxt) {
      valEl.textContent = hTxt;
      ring.setAttribute("aria-label",(timerEntry ? t("Stop · ") : t("Hold "))+hTxt);
    }
    const fillEl = $(".holdFill",ring);
    if (fillEl) fillEl.setAttribute("stroke-dashoffset",timerEntry ? (150.8*(1-fraction(timerEntry))).toFixed(2) : 0);
    const phase = Math.floor((now-(timerEntry?.started || now))/1000)%10;
    const breath = $(".breathDot");
    if (breath && breath.start!==timerEntry?.started) {
      breath.start=timerEntry?.started;
      const animation = breath.getAnimations?.()[0];
      if (animation) animation.currentTime = now-(breath.start || now);
    }
    const bTxt = !timerEntry ? t("Hold") : phase<4 ? t("Inhale ")+(4-phase) : t("Exhale ")+(10-phase);
    const bEl = $(".breathPill b");
    if (bEl && bEl.textContent !== bTxt) bEl.textContent = bTxt;
    if (timerEntry?.meta?.purpose==="hold" && timerEntry.endsAt>now && !practice.auto) {
      const totalSec = Math.round((timerEntry.endsAt - (timerEntry.started || now)) / 1000);
      // Extending the same hold replaces the native alarm, not its coaching clock.
      if (!holdClock || holdClock.started !== timerEntry.started || holdClock.code !== timerEntry.meta.moveId) {
        holdClock = {started:timerEntry.started,code:timerEntry.meta.moveId,spokenMarks:new Set(),
          quietUntil:(timerEntry.started ?? now)+2500};
      }
      if (totalSec >= 10) {
        guideBreath(holdClock,totalSec,timerEntry.endsAt,(now-(timerEntry.started || now))/1000,now);
      }
    }
  }
  const box = $("#rest");
  const show = !!rest && navigation.page==="Lift";
  document.body.classList.toggle("resting",show);
  if (!show) { if (box.children.length) { box.innerHTML = ""; lastRestTxt = ""; } }
  else {
    if (!box.children.length) box.innerHTML = "<b></b>"+btn(esc(t("−30s")),"adjust",-30)+btn(esc(t("+30s")),"adjust",30)+btn(esc(t("Skip")),"adjust",0)+
      '<div class="restBar"><span class="restBarFill"></span></div>';
    const rTxt = t("Rest ")+formatTime(remain(rest));
    if (rTxt !== lastRestTxt) { $("b",box).textContent = lastRestTxt = rTxt; }
    $(".restBarFill",box).style.setProperty("--pct",(100*fraction(rest)).toFixed(1)+"%");
  }
  const clockEls = document.querySelectorAll("[data-workout-clock]");
  if (clockEls.length) {
    const wt = workoutTime();
    for (const el of clockEls) if (el.textContent !== wt) el.textContent = wt;
  }
  clearTimeout(pulse);
  if (document.hidden) return;
  if (awake) pulse = setTimeout(() => { effects.rollover(); tickTimers(); },125);
  else if (clockEls.length && state.workoutClock && !state.workoutClock.end) pulse = setTimeout(() => { effects.rollover(); tickTimers(); },1000);
  else {
    const nextMidnight = new Date(offsetDay(localDay(),1)+"T00:00:01").getTime() - now;
    pulse = setTimeout(() => { effects.rollover(); tickTimers(); },Math.max(1000,Math.min(nextMidnight,3600000)));
  }
}
