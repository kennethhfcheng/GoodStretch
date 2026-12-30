const MUSIC_LEVEL = .54, DUCK_LEVEL = .28;

// Browsers can leave resume() pending indefinitely when autoplay is blocked.
export async function resumeAudio(context) {
  let timeout;
  try {
    await Promise.race([context.resume?.(), new Promise(resolve => { timeout = setTimeout(resolve, 1500); })]);
  } catch {} finally { clearTimeout(timeout); }
}

// One gesture-unlocked clock for timer chimes, speech and the ambient bed.
export function createAudio(host = globalThis.window ?? globalThis) {
  let context, resuming, manifest, selected, music, track, duck, speaking = false;
  let wanted = false, generation = 0, releaseTimer;

  function unlock() {
    try { if (host.navigator?.audioSession) host.navigator.audioSession.type = "playback"; } catch {}
    try {
      context ||= new (host.AudioContext || host.webkitAudioContext)();
      if (context.state !== "running") resuming ||= resumeAudio(context).finally(() => { resuming = null; });
      return context;
    } catch { return null; }
  }

  async function request(file, retry) {
    // The worker also honors reload for the manifest and full MP3s.
    const response = await host.fetch("audio/" + file, retry ? {cache:"reload"} : undefined);
    if (!response.ok) throw Error("Audio unavailable");
    return response;
  }

  async function load(key, retry = false) {
    if (!context?.decodeAudioData || !host.fetch || host.location?.protocol === "file:") return null;
    const pending = manifest ||= request("manifest.json", retry).then(r => r.json()).catch(() => (manifest = null));
    const catalog = await pending;
    const info = key === "music" ? catalog?.music : catalog?.voices?.[key];
    if (!info) return null;
    const response = await request(info.file, retry);
    const bytes = await response.arrayBuffer();
    function mismatch() {
      // A worker may have activated between the manifest and MP3 fetches.
      if (manifest === pending) manifest = null;
      return retry ? null : load(key, true);
    }
    let checkDuration = false;
    if (host.crypto?.subtle?.digest) {
      const hash = new Uint8Array(await host.crypto.subtle.digest("SHA-256", bytes));
      const hex = Array.from(hash, b => b.toString(16).padStart(2, "0")).join("");
      if (hex !== info.sha256) return mismatch();
    } else {
      if (!info.bytes || bytes.byteLength !== info.bytes) return mismatch();
      checkDuration = true;
    }
    const buffer = await context.decodeAudioData(bytes);
    if (checkDuration && (!Number.isFinite(buffer.duration) || !Number.isFinite(info.duration)
        || Math.abs(buffer.duration - info.duration) > .35 + 1e-9)) return mismatch();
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
    return { ...info, buffer };
  }

  function pack(key) {
    if (selected?.key !== key) {
      const entry = { key, ready:load(key).catch(() => null) };
      selected = entry;
      entry.ready.then(result => {
        entry.clip = result;
        if (!result && selected === entry) selected = null;
      });
    }
    return selected.ready;
  }

  function cueDuration(packKey, key) {
    const clip = selected?.key === packKey && selected.clip;
    const cue = clip?.cues?.[key];
    return cue ? (cue.end - cue.start) / clip.playbackRate : key === "switch_sides" ? 2.4 : 2.5;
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

  function duckMusic(on) {
    speaking = on;
    clearTimeout(releaseTimer);
    if (!duck) return;
    const gain = duck.gain;
    if (on) gain.setTargetAtTime(DUCK_LEVEL, context.currentTime, .14);
    else releaseTimer = setTimeout(() => {
      gain.setTargetAtTime(MUSIC_LEVEL, context.currentTime, .55);
    }, 400);
  }

  async function setMusic(on, {fadeOut = .5} = {}) {
    if (wanted === on) return;
    wanted = on;
    const ticket = ++generation;
    if (!on) {
      if (track) {
        ramp(track.fade.gain, 0, fadeOut);
        track.source.stop(context.currentTime + fadeOut);
        track = duck = null;
      }
      return;
    }
    try {
      music ||= load("music").catch(() => null).then(result => {
        if (!result) music = null;
        return result;
      });
      const clip = await music;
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

  return { unlock, pack, cueDuration, setMusic, duckMusic, get context() { return context; }, get resuming() { return resuming; } };
}

export const audio = createAudio();

