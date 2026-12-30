import { state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { currentLang } from "../core/i18n.js";
import { audio, createAudio, resumeAudio } from "./audio.js";

const BREATH_COOLDOWN_MS = 3400;

const VOICE_PATTERNS = {
  en: {
    female: /samantha|karen|moira|serena|tessa|ava|allison|zoe|aria|jenny|emma|sonia|libby|zira|google us english(?!.*male)|google uk english female|female|en-us-x-(?:sfg|tpc|iob|tpf)|en-gb-x-(?:gba|rjs|fis)/i,
    male: /daniel|alex|aaron|arthur|oliver|gordon|evan|nathan|guy|christopher|andrew|ryan|david|mark|google uk english male|google us english.*male|\bmale\b|en-us-x-(?:iom|tpd|iol)|en-gb-x-(?:gbd|gbb|rjm)/i
  },
  yue: {
    female: /sin-?ji|hiumaan|hiugaai|tracy|kwai|female|zh-hk-x-hko|yue-hk-x-yud|google 粵語(?!.*男)/i,
    male: /wanlung|danny|kwok|\bmale\b|男|zh-hk-x-hkm|yue-hk-x-yum/i
  }
};

export function resolveVoiceLang(pref = state?.voiceLang, uiLang = currentLang()) {
  if (pref === "en" || pref === "yue") return pref;
  return uiLang === "zh-Hant" ? "yue" : "en";
}

export function resolveVoiceGender(pref = state?.voiceGender, figure = state?.figure) {
  if (pref === "male" || pref === "female") return pref;
  return figure === "male" ? "male" : "female";
}

export function voicePhrase(key, lang = resolveVoiceLang(), host = globalThis.window ?? globalThis) {
  if (!key.startsWith("move_")) return DATA.coaching[key]?.[lang === "yue" ? 1 : 0] || "";
  const id = key.slice(5);
  const override = DATA.coaching.moveNames?.[id];
  const name = override?.en || DATA.exercises[id]?.shortName || id;
  const zh = override?.yue || host.GOODSTRETCH_LOCALES?.["zh-Hant"]?.exercises?.[id]?.shortName;
  return lang === "yue" ? `${zh || name}。` : `${name}.`;
}

export function autoMoveCueKeys({ phase, moveId, cursor = 0, total = 1, bilateral = false }) {
  const move = "move_" + moveId;
  if (phase !== "ready") return bilateral ? [move, "begin_left"] : [move];
  const left = total - cursor;
  if (total >= 4 && cursor === Math.floor(total / 2)) return ["halfway_routine", move];
  if (left === 1) return ["last_stretch", move];
  return left === 2 || left === 3 ? ["left_" + left, move] : [move];
}

export function restCueKey(seconds) {
  return [15, 20, 30].includes(seconds) ? "rest_" + seconds : "rest_generic";
}

export function setCueKeys(set, total, bilateral) {
  const key = `set_${set}_${total}`;
  if (!["set_2_2", "set_2_3", "set_3_3"].includes(key)) return [bilateral ? "begin_left" : "begin"];
  return bilateral ? [key, "begin_left"] : [key];
}

export function autoCountdownCueKey({ phase, seconds, remaining, spokenMarks }) {
  if (phase !== "active" || !spokenMarks) return null;
  const key = seconds >= 30 && remaining === Math.floor(seconds / 2) ? "halfway"
    : seconds >= 20 && remaining === 10 ? "left_10s" : null;
  if (!key || spokenMarks.has(key)) return null;
  spokenMarks.add(key);
  return key;
}

// Both clocks count down to the same integer milestones, but a tick can run
// late. Use the fractional remaining time and recheck after asynchronous decode.
function nextSpeechDeadline(seconds, endsAt, now) {
  const remaining = (endsAt - now) / 1000;
  const half = Math.floor(seconds / 2);
  if (seconds >= 30 && remaining > half) return endsAt - half * 1000;
  if (seconds >= 20 && remaining > 10) return endsAt - 10000;
  return endsAt;
}

export function guideBreath(clock, seconds, endsAt, elapsed, now, coach = voice) {
  const key = elapsed % 10 < 4 ? "inhale" : "exhale";
  const marks = clock.spokenMarks;
  const milestone = autoCountdownCueKey({phase:"active", seconds,
    remaining:Math.ceil((endsAt-now)/1000), spokenMarks:marks});
  const deadline = nextSpeechDeadline(seconds, endsAt, now);
  if (milestone) {
    clock.lastBreath = key;
    return coach.play(milestone, {now, deadline});
  }
  if (key === clock.lastBreath || clock.pendingBreath) return;
  clock.lastBreath = null;
  const duration = coach.cueDuration(key);
  if (duration + .35 > (deadline-now)/1000) {
    clock.lastBreath = key;
    return;
  }
  // A busy opening cue may finish mid-cycle. Never start an inhale just
  // before the visual exhale (or vice versa).
  const change = now + 1000*((key === "inhale" ? 4 : 10) - elapsed % 10);
  if (duration > (change-now)/1000) return;
  clock.pendingBreath = key;
  return coach.play(key, {now, deadline:Math.min(deadline, change + 350)}).then(played => {
    if (clock.spokenMarks !== marks) return;
    clock.pendingBreath = null;
    if (played) clock.lastBreath = key;
  });
}

export function pickCalmVoice(voices, voiceLang = "en", gender = "female") {
  if (!Array.isArray(voices) || !voices.length) return { voice: null, matchedGender: false };
  const langMatch = voiceLang === "yue"
    ? v => /^(?:zh[-_]HK|yue(?:[-_]HK|[-_]Hant)?)$/i.test(v.lang) || /cantonese|粵語|廣東話|hong kong/i.test(v.name || "")
    : v => /^en(?:[-_](?:US|GB|AU|CA|IE|NZ))?/i.test(v.lang);
  const candidates = voices.filter(langMatch);
  const pool = candidates.length ? candidates : (
    voiceLang === "yue" ? voices.filter(v => /^zh/i.test(v.lang)) : voices.filter(v => /^en/i.test(v.lang))
  );
  if (!pool.length) return { voice: null, matchedGender: false };

  const patterns = VOICE_PATTERNS[voiceLang] || VOICE_PATTERNS.en;
  const want = gender === "male" ? patterns.male : patterns.female;
  const other = gender === "male" ? patterns.female : patterns.male;
  const preferQuality = list =>
    list.find(v => /enhanced|premium|natural|neural|siri/i.test(v.name || "")) ||
    list.find(v => v.localService) ||
    list[0];

  const exact = pool.filter(v => want.test(`${v.name || ""} ${v.voiceURI || ""}`));
  if (exact.length) return { voice: preferQuality(exact), matchedGender: true };
  const neutral = pool.filter(v => !other.test(`${v.name || ""} ${v.voiceURI || ""}`));
  if (neutral.length) return { voice: preferQuality(neutral), matchedGender: false };
  return { voice: preferQuality(pool), matchedGender: false };
}

export function createVoiceCoach(
  host = globalThis.window ?? globalThis,
  optionsFn = () => ({ enabled: state?.voiceGuidance !== false }),
  engine = createAudio(host)
) {
  let lastHighPriorityAt = -Infinity, generation = 0, busy = false;
  let sources = [], utterance, voices = [], speechTimer, voiceGain, onFinish, startsAt;
  const synth = host.speechSynthesis;

  function options() {
    const cfg = optionsFn();
    const lang = cfg?.lang || resolveVoiceLang();
    const gender = cfg?.gender || resolveVoiceGender();
    return { enabled: cfg !== false && cfg?.enabled !== false, lang, gender,
      key: lang + (gender === "male" ? "-m" : "-f") };
  }

  function refreshVoices() {
    try {
      const list = synth?.getVoices?.();
      if (list?.length) voices = list;
    } catch {}
  }
  synth?.addEventListener?.("voiceschanged", refreshVoices);

  function finish(ticket) {
    if (ticket !== generation) return;
    clearTimeout(speechTimer);
    sources = [];
    utterance = null;
    busy = false;
    voiceGain = null;
    engine.duckMusic(false);
    const done = onFinish;
    onFinish = null;
    done?.();
  }

  function stop() {
    // A scheduled source may still be waiting for the chime to finish.
    const unstarted = busy && (startsAt === Infinity || startsAt > engine.context?.currentTime);
    generation++;
    const end = voiceGain && engine.context.currentTime + .020;
    if (voiceGain) {
      voiceGain.setValueAtTime(voiceGain.value, engine.context.currentTime);
      voiceGain.linearRampToValueAtTime(0, end);
    }
    for (const source of sources) {
      source.onended = null;
      try { source.stop(end); } catch {}
    }
    if (utterance) {
      utterance.onend = utterance.onerror = null;
      try { synth.cancel(); } catch {}
    }
    if (busy) finish(generation);
    return unstarted;
  }

  function unlock() {
    const cfg = options();
    if (!cfg.enabled) return;
    engine.unlock();
    refreshVoices();
    return engine.pack(cfg.key);
  }

  function fallback(keys, cfg, ticket, delay, deadline) {
    if (!synth?.speak || !host.SpeechSynthesisUtterance) return false;
    const text = keys.map(key => voicePhrase(key, cfg.lang, host)).join(" ").trim();
    if (!text) return false;
    refreshVoices();
    const { voice, matchedGender } = pickCalmVoice(voices, cfg.lang, cfg.gender);
    const u = utterance = new host.SpeechSynthesisUtterance(text);
    u.lang = voice?.lang || (cfg.lang === "yue" ? "zh-HK" : "en-US");
    u.rate = cfg.lang === "yue" ? .90 : .88;
    u.pitch = cfg.gender === "male" ? (matchedGender ? .94 : .84) : (matchedGender ? .98 : 1.04);
    if (voice) u.voice = voice;
    u.onend = u.onerror = () => finish(ticket);
    const speak = () => {
      if (ticket !== generation) return;
      if (host.document?.hidden || Date.now() >= deadline) return finish(ticket);
      try {
        if (synth.paused) synth.resume?.();
        engine.duckMusic(true);
        const timeout = Math.min(deadline - Date.now(), Math.max(4000, text.length * 180));
        speechTimer = setTimeout(() => { if (ticket === generation) stop(); }, timeout);
        startsAt = -Infinity;
        synth.speak(u);
      } catch { stop(); }
    };
    if (delay) speechTimer = setTimeout(speak, delay * 1000);
    else speak();
    return ticket === generation;
  }

  function cueDuration(key) {
    return engine.cueDuration?.(options().key, key) ?? 2.5;
  }

  async function play(cues, { now = Date.now(), delay = 0, force = false, deadline = Infinity, onEnd } = {}) {
    const cfg = options();
    const keys = Array.isArray(cues) ? cues : [cues];
    if (!cfg.enabled || !keys.length || host.document?.hidden) return false;
    const breath = keys[0] === "inhale" || keys[0] === "exhale";
    if (breath && (busy || now - lastHighPriorityAt < BREATH_COOLDOWN_MS)) return false;
    stop();
    const ticket = generation;
    if (!breath) lastHighPriorityAt = now;
    busy = true;
    startsAt = Infinity;
    onFinish = onEnd;
    try {
      const clip = await engine.pack(cfg.key);
      if (ticket !== generation) return;
      if (engine.resuming) await engine.resuming;
      if (ticket !== generation) return;
      const ctx = engine.context;
      if (ctx && ctx.state !== "running" && (force || host.navigator?.userActivation?.isActive)) {
        await resumeAudio(ctx);
        if (ticket !== generation) return;
      }
      const current = options();
      if (Number.isFinite(deadline)) {
        // Decode time consumes the chime lead. Reserve the actual decoded
        // slice(s) before starting any source, including priority reminders.
        const ready = Date.now();
        delay = Math.max(0, delay - (ready - now)/1000);
        const duration = keys.reduce((sum, key) => {
          const cue = clip?.cues[key];
          return sum + (cue ? (cue.end - cue.start)/clip.playbackRate : cueDuration(key));
        }, .46 * (keys.length - 1));
        const margin = keys[0] === "switch_sides" ? .25 : .35;
        if (ready + (duration + delay + margin)*1000 > deadline + 1e-6) {
          finish(ticket);
          return false;
        }
      }
      if (!current.enabled || current.key !== cfg.key || host.document?.hidden || (ctx && ctx.state !== "running")) {
        finish(ticket);
        return false;
      }
      if (!clip) {
        if (fallback(keys, cfg, ticket, delay, deadline)) return true;
        finish(ticket);
        return false;
      }
      let when = ctx.currentTime + delay;
      startsAt = when;
      engine.duckMusic(true);
      const output = ctx.createGain();
      voiceGain = output.gain;
      output.connect(ctx.destination);
      for (const key of keys) {
        const { start, end } = clip.cues[key];
        const source = ctx.createBufferSource();
        source.buffer = clip.buffer;
        source.playbackRate.value = clip.playbackRate;
        source.connect(output);
        sources.push(source);
        source.start(when, start, end - start);
        when += (end - start) / clip.playbackRate + .46;
      }
      sources.at(-1).onended = () => finish(ticket);
      return true;
    } catch {
      if (ticket === generation) stop();
      return false;
    }
  }

  return { unlock, play, stop, cueDuration };
}

export const voice = createVoiceCoach(undefined, undefined, audio);
