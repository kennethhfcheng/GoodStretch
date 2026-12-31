const MUSIC_LEVEL = .54, DUCK_LEVEL = .28;
const DUCK_HOLD_MS = 750;

// Browsers can leave resume() pending indefinitely when autoplay is blocked.
export async function resumeAudio(context) {
  let timeout;
  try {
    await Promise.race([context.resume?.(), new Promise(resolve => { timeout = setTimeout(resolve, 1500); })]);
  } catch {} finally { clearTimeout(timeout); }
}

// One gesture-unlocked clock for timer chimes, speech and the ambient bed.
export function createAudio(host = globalThis.window ?? globalThis) {
  let context, resuming, manifest, voices, selected, music, track, duck, speaking = false;
  let wanted = false, generation = 0, releaseTimer;

  function unlock() {
    try { if (host.navigator?.audioSession) host.navigator.audioSession.type = "playback"; } catch {}
    try {
      context ||= new (host.AudioContext || host.webkitAudioContext)();
      if (context.state !== "running") resuming ||= resumeAudio(context).finally(() => { resuming = null; });
      return context;
    } catch { return null; }
  }

  const decoded = new Map(), transfers = new Map();
  let plan, controller;
  const shard = key => /^(?:setup|form|mid)_/.test(key) ? "ex_" + key.split("_")[1] : "shared";

  async function request(file, retry) {
    // The worker also honors reload for the manifest and full MP3s.
    const options = retry ? {cache:"reload"} : {};
    if (host.AbortSignal?.timeout) options.signal = host.AbortSignal.timeout(5000);
    const response = await host.fetch("audio/" + file, options);
    if (!response.ok) throw Error("Audio unavailable");
    return response;
  }

  function transfer(file, retry) {
    const id = file + (retry ? ":reload" : "");
    if (!transfers.has(id)) {
      transfers.set(id, request(file,retry).then(r => r.arrayBuffer()).finally(() => transfers.delete(id)));
    }
    return transfers.get(id);
  }

  function catalog(retry) {
    return manifest ||= request("manifest.json",retry).then(r => r.json()).then(data => {
      voices = data.voices;
      return data;
    }).catch(() => (manifest = null));
  }

  // Warm compressed bytes through the worker. Only gesture playback decodes PCM.
  async function warm(key, ids, withMusic) {
    const worker = host.navigator?.serviceWorker?.controller;
    if (!worker || host.navigator.onLine === false) return;
    const signature = JSON.stringify([key, ids, withMusic]);
    if (plan === signature && worker === controller) return;
    if (worker !== controller) manifest = null;
    controller = worker;
    plan = signature;
    const data = await catalog();
    const files = key ? ["shared", ...new Set(ids.map(id => "ex_" + id))]
      .map(group => data?.voices?.[key]?.shards?.[group]?.file) : [];
    if (withMusic) files.push(data?.music?.file);
    let failed = false;
    async function run() {
      while (plan === signature && controller === worker && files.length) {
        const file = files.shift();
        if (!file) { failed = true; continue; }
        try { await transfer(file); } catch { failed = true; }
      }
    }
    await Promise.all([run(), run()]);
    if (failed && plan === signature) plan = null;
  }

  async function load(key, group, retry = false, current = () => true) {
    if (!context?.decodeAudioData || !host.fetch || host.location?.protocol === "file:") return null;
    const pending = catalog(retry);
    const data = await pending;
    if (!current()) return null;
    const pack = data?.voices?.[key];
    const info = key === "music" ? data?.music : pack?.shards?.[group];
    if (!info) return data ? mismatch() : null;
    const bytes = await transfer(info.file,retry);
    function mismatch() {
      if (!current()) return null;
      // A worker may have activated between the manifest and MP3 fetches.
      if (manifest === pending) manifest = null;
      return retry ? null : load(key, group, true, current);
    }
    if (!info.bytes || bytes.byteLength !== info.bytes) return mismatch();
    if (host.crypto?.subtle?.digest) {
      const hash = new Uint8Array(await host.crypto.subtle.digest("SHA-256", bytes));
      const hex = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
      if (hex !== info.sha256) return mismatch();
    }
    if (!current()) return null;
    let buffer;
    try {
      buffer = await context.decodeAudioData(bytes.slice ? bytes.slice(0) : bytes);
    } catch { return mismatch(); }
    if (!current()) return null;
    if (!Number.isFinite(buffer.duration) || !Number.isFinite(info.duration)
        || Math.abs(buffer.duration - info.duration) > .35 + 1e-9) return mismatch();
    if (key === "music") {
      // The encoder can quantize identical PCM differently. Blend the last
      // 100 ms into the duplicate pre-roll, ending on consecutive samples.
      const start = Math.round(info.loopStart * buffer.sampleRate);
      const end = Math.round(info.loopEnd * buffer.sampleRate);
      const n = Math.round(buffer.sampleRate / 10);
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const data = buffer.getChannelData(channel);
        for (let i = 0; i < n; i++) {
          const f = i / (n - 1);
          data[end-n+i] = (1-f) * data[end-n+i] + f * data[start-n+i];
        }
      }
    }
    return { ...info, playbackRate:pack?.playbackRate, buffer };
  }

  function select(key) {
    if (key !== selected) decoded.clear();
    selected = key;
  }

  function getShard(key, group) {
    select(key);
    let entry = decoded.get(group);
    if (!entry) {
      entry = {};
      const current = () => decoded.get(group) === entry;
      entry.ready = load(key,group,false,current).catch(() => null).then(clip => {
        if (!current()) return null;
        entry.clip = clip;
        if (!clip) decoded.delete(group);
        return clip;
      });
    }
    decoded.delete(group);
    decoded.set(group,entry);
    const exercises = [...decoded.keys()].filter(g => g !== "shared");
    if (exercises.length > 2) decoded.delete(exercises[0]);
    return entry.ready;
  }

  function prepare(key, current, next) {
    const keep = new Set(["shared", "ex_" + current]);
    if (next) keep.add("ex_" + next);
    for (const group of decoded.keys()) if (!keep.has(group)) decoded.delete(group);
    const essential = Promise.all([getShard(key,"shared"),getShard(key,"ex_" + current)]);
    if (next) getShard(key,"ex_" + next);
    return essential;
  }

  async function pack(key, keys = []) {
    const groups = [...new Set(keys.length ? keys.map(shard) : ["shared"])];
    const clips = await Promise.all(groups.map(group => getShard(key,group)));
    // One group can be evicted while the other is still decoding.
    if (clips.some((c,i) => !c || decoded.get(groups[i])?.clip !== c)) return null;
    const cues = {};
    for (const clip of clips) {
      for (const [id, cue] of Object.entries(clip.cues)) cues[id] = {...cue, buffer:clip.buffer};
    }
    if (keys.some(k => !cues[k])) return null;
    return {playbackRate:clips[0].playbackRate, cues};
  }

  function cueDuration(packKey, key) {
    const clip = selected === packKey && decoded.get(shard(key))?.clip;
    // A ready screen can appear before its prefetched exercise has decoded.
    const pack = voices?.[packKey];
    const cue = clip?.cues?.[key] ?? pack?.shards?.[shard(key)]?.cues?.[key];
    return cue ? (cue.end - cue.start) / (clip?.playbackRate ?? pack.playbackRate) : key === "switch_sides" ? 2.4 : 2.5;
  }

  // Separate gain stages let a cue duck during fade-in, or end during fade-out.
  function ramp(param, value, seconds) {
    const now = context.currentTime;
    if (param.cancelAndHoldAtTime) param.cancelAndHoldAtTime(now);
    else {
      const held = param.value;
      param.cancelScheduledValues(now);
      param.setValueAtTime(held, now);
    }
    param.linearRampToValueAtTime(value, now + seconds);
  }

  function releaseDuck() {
    if (releaseTimer == null) return;
    clearTimeout(releaseTimer);
    releaseTimer = null;
    duck?.gain.setTargetAtTime(MUSIC_LEVEL, context.currentTime, .55);
  }

  function duckMusic(on, until = 0) {
    speaking = on;
    clearTimeout(releaseTimer);
    releaseTimer = null;
    if (!duck) return;
    if (on) duck.gain.setTargetAtTime(DUCK_LEVEL, context.currentTime, .14);
    // Keep the normal grace period after the next reminder is due. Its onset
    // cancels this timer, and a missed reminder cannot leave the bed ducked.
    else releaseTimer = setTimeout(releaseDuck, Math.max(0, until - Date.now()) + DUCK_HOLD_MS);
  }

  function prepareMusic() {
    return music ||= load("music").catch(() => null).then(result => {
      if (!result) music = null;
      return result;
    });
  }

  async function setMusic(on, {fadeOut = .5} = {}) {
    if (wanted === on) return;
    wanted = on;
    const ticket = ++generation;
    if (!on) {
      releaseDuck();
      if (track) {
        ramp(track.fade.gain, 0, fadeOut);
        track.source.stop(context.currentTime + fadeOut);
        track = duck = null;
      }
      return;
    }
    try {
      const clip = await prepareMusic();
      if (ticket !== generation) return;
      if (!clip) { wanted = false; return; }
      const source = context.createBufferSource(), fade = context.createGain();
      duck = context.createGain();
      duck.gain.value = speaking ? DUCK_LEVEL : MUSIC_LEVEL;
      fade.gain.value = 0;
      source.buffer = clip.buffer;
      source.loop = true;
      source.loopStart = clip.loopStart;
      source.loopEnd = clip.loopEnd;
      source.connect(fade).connect(duck).connect(context.destination);
      source.start(context.currentTime, clip.loopStart);
      track = { source, fade };
      ramp(fade.gain, 1, 1.2);
    } catch { wanted = false; }
  }

  return { unlock, pack, prepare, warm, select, cueDuration, prepareMusic, setMusic, duckMusic, releaseDuck, get context() { return context; }, get resuming() { return resuming; } };
}

export const audio = createAudio();
