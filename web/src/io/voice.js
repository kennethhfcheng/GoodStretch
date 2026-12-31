import { state } from "../core/context.js";
import { DATA } from "../core/data.js";
import { currentLang } from "../core/i18n.js";
import { audio, createAudio, resumeAudio } from "./audio.js";

const BREATH_COOLDOWN_MS = 2600;
const SYMMETRIC_SETUP = new Set(["E07", "E09"]);
const SIDE_LYING = new Set(["S03", "U03"]);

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
  const name = override?.[0] || DATA.exercises[id]?.shortName || id;
  const zh = override?.[1] || host.GOODSTRETCH_LOCALES?.["zh-Hant"]?.exercises?.[id]?.shortName;
  return lang === "yue" ? `${zh || name}。` : `${name}.`;
}

export function autoMoveCueKeys({ phase, moveId, variant, cursor = 0, total = 1, bilateral = false }) {
  if (phase !== "ready") {
    const form = moveId === "E11" && variant === "full-reach" ? "form_E11_full_reach" : "form_" + moveId;
    // The setup already placed the limbs. In side-lying moves the working
    // side is the opposite of the side resting on the mat.
    return bilateral && SYMMETRIC_SETUP.has(moveId) ? ["begin_left", form] : [form];
  }
  const move = moveId === "S03" && variant?.includes("ankle") ? "setup_S03_ankle" : "setup_" + moveId;
  if (!cursor) return [move];
  const left = total - cursor;
  if (total >= 4 && cursor === Math.floor(total / 2)) return ["halfway_routine", move];
  if (left === 1) return ["last_stretch", move];
  return left === 2 || left === 3 ? ["left_" + left, move] : [move];
}

export function restCueKey(seconds) {
  return [15, 20, 30].includes(seconds) ? "rest_" + seconds : "rest_generic";
}

export function setCueKeys(set, total, bilateral, moveId) {
  const key = `set_${set}_${total}`;
  const beginLeft = bilateral && !SIDE_LYING.has(moveId);
  if (!["set_2_2", "set_2_3", "set_3_3"].includes(key)) return [beginLeft ? "begin_left" : "begin"];
  return beginLeft ? [key, "begin_left"] : [key];
}

export function autoCountdownCueKey({ phase, seconds, remaining, spokenMarks }) {
  if (phase !== "active" || !spokenMarks) return null;
  const key = seconds >= 30 && remaining === Math.floor(seconds / 2) ? "halfway"
    : seconds >= 20 && remaining === 10 ? "left_10s" : null;
  return spokenMarks.has(key) ? null : key;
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

const MIDS = new Set(["E01","E03","E06","S03","S04"]);
const replayable = key => /^(setup_|form_|switch_|begin_left$|release$)/.test(key);
const HALFWAY_KEYS = ["halfway_1", "halfway_2", "halfway_3"];

export async function guideBreath(clock, seconds, endsAt, elapsed, now, coach = voice) {
  const marks = clock.spokenMarks;
  const rotation = clock.rotation ||= {};
  const direction = elapsed % 10 < 4 ? "inhale" : "exhale";
  // On a 30 s hold the shortest Cantonese reminder has just 190 ms of
  // slack. Queue it one tick ahead but start it exactly at the midpoint.
  const untilHalf = endsAt - Math.floor(seconds/2)*1000 - now;
  const lead = seconds === 30 && untilHalf > 0 && untilHalf <= 250 ? untilHalf : 0;
  const remaining = Math.ceil((endsAt-now-lead)/1000);
  const milestone = autoCountdownCueKey({phase:"active", seconds, remaining, spokenMarks:marks});
  // Manual holds have their own clock. A bilateral left hold flows straight into switch.
  const releaseAt = clock.release ? endsAt - 1000*(coach.cueDuration("release") + .35) : endsAt;
  const release = clock.release && now >= releaseAt - 1000;
  if (clock.pendingBreath || marks.has("release")) return;
  if (!release && (marks.has("left_10s") || (!milestone && now < clock.quietUntil))) return;
  let deadline = Math.min(nextSpeechDeadline(seconds, endsAt, now+lead), releaseAt);
  const pool = milestone || direction;
  let key;
  if (release) {
    key = "release";
    deadline = endsAt;
  } else if (milestone === "halfway" && MIDS.has(clock.code) && rotation.lastMid !== clock.code) {
    key = "mid_" + clock.code;
  } else {
    if (!milestone) {
      if (direction === (clock.lastBreath ?? rotation.direction)) return;
      const change = now + 1000*((direction === "inhale" ? 4 : 10) - elapsed % 10);
      deadline = Math.min(deadline, change + 350);
    }
    key = pool + "_" + ((rotation[pool] || 0) + 1);
  }
  const delay = release ? Math.max(0,(releaseAt-now)/1000) : lead/1000;
  // play() reserves 350 ms again after decoding. Leave 900 ms in total
  // between the midpoint and the ten-second reminder.
  if (milestone === "halfway") deadline -= 550;
  const duckUntil = seconds === 30 && milestone === "halfway" ? endsAt - 10000 : 0;
  let scheduledEnd;
  const attempt = async candidate => {
    // Subtracting Unix millisecond timestamps can round the release by a fraction of a microsecond.
    if (coach.cueDuration(candidate) + delay + .35 > (deadline-now)/1000 + 1e-6) return false;
    clock.pendingBreath = candidate;
    return coach.play(candidate, {now, delay, deadline, duckUntil, optional:true, onScheduled:end => { scheduledEnd = end; }});
  };
  try {
    let played = await attempt(key);
    if (played === false && milestone === "halfway" && clock.spokenMarks === marks) {
      // Re-read durations here, since a cold decode can change the estimate.
      const shortest = HALFWAY_KEYS.reduce((a,b) => coach.cueDuration(a) <= coach.cueDuration(b) ? a : b);
      if (shortest !== key) {
        key = shortest;
        played = await attempt(key);
      }
    }
    if (clock.spokenMarks !== marks || !played) return played;
    clock.quietUntil = (scheduledEnd ?? now + (delay + coach.cueDuration(key))*1000) + BREATH_COOLDOWN_MS;
    if (release) marks.add("release");
    else {
      if (milestone) marks.add(milestone);
      if (milestone === "halfway") rotation.lastMid = key.startsWith("mid_") ? clock.code : null;
      if (!key.startsWith("mid_")) rotation[pool] = Number(key.at(-1)) % (milestone ? 3 : 4);
      if (!milestone) clock.lastBreath = rotation.direction = direction;
    }
    return true;
  } finally {
    if (clock.spokenMarks === marks) clock.pendingBreath = null;
  }
}

export function pickCalmVoice(voices, voiceLang = "en", gender = "female") {
  if (!Array.isArray(voices) || !voices.length) return { voice: null, matchedGender: false };
  const langMatch = voiceLang === "yue"
    ? v => !/mandarin|putonghua|普通[話话]|國語|国语|xiaoxiao|yunxi|yunjian|yunyang|xiaoyi|xiaochen|zh[-_]cn|cmn/i.test(`${v.lang} ${v.name} ${v.voiceURI}`) &&
      (/^(?:zh[-_]HK|yue(?:[-_]HK|[-_]Hant)?)$/i.test(v.lang) || /cantonese|粵語|廣東話/i.test(v.name || ""))
    : v => /^en(?:[-_](?:US|GB|AU|CA|IE|NZ))?/i.test(v.lang);
  const pool = voices.filter(langMatch);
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
  let lastHighPriorityAt = -Infinity, generation = 0, busy = false, opening = false;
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
      if (list) voices = list;
    } catch {}
  }
  synth?.addEventListener?.("voiceschanged", refreshVoices);

  function finish(ticket, duckUntil = 0) {
    if (ticket !== generation) return;
    clearTimeout(speechTimer);
    sources = [];
    utterance = null;
    busy = false;
    voiceGain = null;
    engine.duckMusic(false, duckUntil);
    const done = onFinish;
    onFinish = null;
    done?.();
  }

  function queued() {
    if (utterance?.release && startsAt === Infinity) return ["release"];
    if (utterance && utterance.cueEnd > Date.now() + (utterance.release ? 800 : 1000)) return utterance.replay;
    return sources.filter(source => {
      const now = engine.context.currentTime;
      if (source.cueStart > now) return opening || source.cueKey === "release";
      return source.cueEnd > now + (source.cueKey === "release" ? .8 : 1) && replayable(source.cueKey);
    }).map(source => source.cueKey);
  }

  function cancelPlayback() {
    // A scheduled source may still be waiting for the chime to finish.
    const unstarted = opening && busy && (startsAt === Infinity || startsAt > engine.context?.currentTime);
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

  function stop() {
    const unstarted = cancelPlayback();
    // A midpoint can have finished while the music is still waiting for left_10s.
    engine.releaseDuck?.();
    return unstarted;
  }

  function warm(ids, withMusic) {
    const cfg = options();
    const key = cfg.enabled ? cfg.key : null;
    engine.select(key);
    return engine.warm(key, ids, withMusic);
  }

  function prepare(current, next) {
    const cfg = options();
    if (cfg.enabled) return engine.prepare(cfg.key, current, next);
  }

  function unlock() {
    const cfg = options();
    if (!cfg.enabled) return;
    engine.unlock();
    refreshVoices();
    return engine.pack(cfg.key);
  }

  function fallback(keys, cfg, ticket, delay, deadline, onError, duckUntil) {
    if (!synth?.speak || !host.SpeechSynthesisUtterance) return false;
    const text = keys.map(key => voicePhrase(key, cfg.lang, host)).join(" ").trim();
    if (!text) return false;
    refreshVoices();
    const { voice, matchedGender } = pickCalmVoice(voices, cfg.lang, cfg.gender);
    if (cfg.lang === "yue" && !voice) return false;
    const u = utterance = new host.SpeechSynthesisUtterance(text);
    u.lang = voice?.lang || (cfg.lang === "yue" ? "zh-HK" : "en-US");
    u.rate = cfg.lang === "yue" ? .90 : .88;
    u.pitch = cfg.gender === "male" ? (matchedGender ? .94 : .84) : (matchedGender ? .98 : 1.04);
    if (voice) u.voice = voice;
    u.release = keys[0] === "release";
    u.replay = keys.filter(replayable);
    u.onend = () => {
      if (ticket !== generation) return;
      if (!/^(inhale|exhale)_/.test(keys[0])) lastHighPriorityAt = Date.now();
      finish(ticket, duckUntil);
    };
    const fail = u.onerror = () => {
      if (ticket !== generation) return;
      stop();
      onError?.();
    };
    const speak = () => {
      if (ticket !== generation) return;
      if (host.document?.hidden || Date.now() >= deadline) return fail();
      try {
        if (synth.paused) synth.resume?.();
        engine.duckMusic(true);
        const timeout = Math.min(deadline - Date.now(), Math.max(4000, text.length * 180));
        speechTimer = setTimeout(fail, timeout);
        // Device TTS has no decoded buffer. Approximate the duration until
        // the actual end event, including longer setup sentences.
        const words = cfg.lang === "yue" ? text.length : text.split(/\s+/).length;
        const estimate = Math.max(words*(cfg.lang === "yue" ? 300 : 450),cueDuration(keys[0])*1000);
        u.cueEnd = Math.min(deadline,Date.now()+estimate);
        startsAt = -Infinity;
        synth.speak(u);
      } catch { fail(); }
    };
    if (delay) speechTimer = setTimeout(speak, delay * 1000);
    else speak();
    return ticket === generation;
  }

  function cueDuration(key) {
    return engine.cueDuration?.(options().key, key) ?? 2.5;
  }

  async function play(cues, { now = Date.now(), delay = 0, force = false, deadline = Infinity, duckUntil = 0, optional = false, onScheduled, onEnd, onError } = {}) {
    const cfg = options();
    let keys = Array.isArray(cues) ? cues : [cues];
    if (!cfg.enabled || !keys.length || host.document?.hidden) return false;
    const breath = /^(inhale|exhale)_/.test(keys[0]);
    if (optional && busy) return false;
    if (breath && (busy || now - lastHighPriorityAt < BREATH_COOLDOWN_MS)) return false;
    cancelPlayback();
    const ticket = generation;
    busy = true;
    opening = !optional;
    startsAt = Infinity;
    onFinish = onEnd;
    try {
      const clip = await engine.pack(cfg.key,keys);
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
        let duration = keys.reduce((sum, key) => {
          const cue = clip?.cues[key];
          return sum + (cue ? (cue.end - cue.start)/clip.playbackRate : cueDuration(key));
        }, .46 * (keys.length - 1));
        if (keys.length === 2 && keys[1].startsWith("setup_") &&
            (!clip || ready + (duration + delay + 1.5)*1000 > deadline)) {
          keys = keys.slice(1);
          duration = cueDuration(keys[0]);
        }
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
        if (fallback(keys, cfg, ticket, delay, deadline, onError, duckUntil)) {
          onScheduled?.(utterance?.cueEnd ?? Date.now() + (delay + cueDuration(keys[0]))*1000);
          return true;
        }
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
        source.buffer = clip.cues[key].buffer;
        source.cueKey = key;
        source.cueStart = when;
        source.cueEnd = when + (end - start) / clip.playbackRate;
        source.playbackRate.value = clip.playbackRate;
        source.connect(output);
        sources.push(source);
        source.start(when, start, end - start);
        when = source.cueEnd + .46;
      }
      const ready = Number.isFinite(deadline) ? Date.now() : now;
      const scheduledEnd = ready + (sources.at(-1).cueEnd - ctx.currentTime)*1000;
      onScheduled?.(scheduledEnd);
      if (!breath) lastHighPriorityAt = scheduledEnd;
      sources.at(-1).onended = () => finish(ticket, duckUntil);
      return true;
    } catch {
      if (ticket === generation) stop();
      return false;
    }
  }

  return { unlock, play, stop, queued, cueDuration, warm, prepare };
}

export const voice = createVoiceCoach(undefined, undefined, audio);
