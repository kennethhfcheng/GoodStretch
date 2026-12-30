"""Offline asset builder. Requires edge-tts, numpy, scipy and ffmpeg on PATH.

Only this script contacts the speech service, using fixed coaching lines and
exercise titles. Re-runs reuse the ignored source cache in assets_src/audio.
"""
import asyncio
import hashlib
import json
import subprocess
from pathlib import Path

import edge_tts
import numpy as np
from scipy import signal

from audio_phrases import lines, source_hash

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "assets/audio"
CACHE = ROOT / "assets_src/audio"
RATE = 24000
VOICES = {
    "en-f": ("en-US-AvaNeural", "-18%", "+0Hz"),
    "en-m": ("en-US-BrianNeural", "-34%", "+0Hz"),
    "yue-f": ("zh-HK-HiuGaaiNeural", "-14%", "+0Hz"),
    "yue-m": ("zh-HK-WanLungNeural", "-24%", "+0Hz"),
}
PHRASES = lines()
# Only the service and its sentence marks use phonetic spellings. The
# manifest fingerprint and device speech use the original exercise names.
PRONUNCIATIONS = {
    "en-f": {"move_E10": "Gloot bridge."},
    # Brian shortens the vowel without a prosodic break before "bridge".
    "en-m": {"move_E10": "Gloot, bridge."},
}


def spoken_line(pack, key):
    en, yue = PHRASES[key]
    return PRONUNCIATIONS.get(pack, {}).get(key, yue if pack.startswith("yue") else en)


async def download(packs=VOICES):
    """One synthesis per voice, keeping sentence marks for slicing."""
    CACHE.mkdir(parents=True, exist_ok=True)
    sources = {}
    for pack in packs:
        voice, speed, pitch = VOICES[pack]
        text = "\n".join(spoken_line(pack, key) for key in PHRASES)
        digest = hashlib.sha256((voice + speed + pitch + text).encode()).hexdigest()[:12]
        path = CACHE / f"{pack}-{digest}.mp3"
        meta = path.with_suffix(".json")
        if not meta.exists() or not path.exists():
            for attempt in range(6):
                try:
                    speech = edge_tts.Communicate(text, voice, rate=speed, pitch=pitch, boundary="SentenceBoundary")
                    data, marks = bytearray(), []
                    async for chunk in speech.stream():
                        if chunk["type"] == "audio":
                            data.extend(chunk["data"])
                        elif chunk["type"] == "SentenceBoundary":
                            marks.append(chunk)
                    spoken = "".join(mark["text"] for mark in marks)
                    if not data or "".join(spoken.split()) != "".join(text.split()):
                        raise ValueError("Incomplete synthesis")
                    path.write_bytes(data)
                    meta.write_text(json.dumps(marks, ensure_ascii=False, indent=2), "utf8")
                    print(pack, len(data), len(marks), flush=True)
                    break
                except Exception as exc:
                    if attempt == 5:
                        raise
                    print(f"Retrying {pack}: {exc}", flush=True)
                    await asyncio.sleep(2 ** attempt)
        sources[pack] = path, json.loads(meta.read_text("utf8"))
    return sources


def loudness(pcm):
    channels = 1 if pcm.ndim == 1 else pcm.shape[1]
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-f", "f32le", "-ar", str(RATE),
           "-ac", str(channels), "-i", "-", "-af", "loudnorm=print_format=json", "-f", "null", "-"]
    scan = subprocess.run(cmd, input=pcm.astype("<f4").tobytes(), stderr=subprocess.PIPE, check=True).stderr.decode()
    return float(json.JSONDecoder().raw_decode(scan[scan.index("{"):])[0]["input_i"])


def encode(name, pcm, target, options):
    """Static programme gain preserves the swells and doesn't lift quiet gaps."""
    path = DEST / name
    channels = 1 if pcm.ndim == 1 else pcm.shape[1]
    cmd = ["ffmpeg", "-hide_banner", "-nostats", "-y", "-f", "f32le", "-ar", str(RATE),
           "-ac", str(channels), "-i", "-"]
    raw = pcm.astype("<f4").tobytes()
    level = loudness(pcm)
    filters = f"volume={target-level:.3f}dB,alimiter=limit=0.72:attack=5:release=55:level=false:latency=true"
    subprocess.run(cmd + ["-loglevel", "error", "-af", filters, "-ar", str(RATE),
                          "-c:a", "libmp3lame", *options, str(path)], input=raw, check=True)
    payload = path.read_bytes()
    print(name, len(payload), flush=True)
    return {"file": name, "bytes": len(payload), "sha256": hashlib.sha256(payload).hexdigest(),
            "duration": len(pcm) / RATE}


def bell(pcm, hz, db, q):
    """RBJ peaking EQ, shared by the piano bus and the vocal chain."""
    a = 10 ** (db / 40)
    omega = 2 * np.pi * hz / RATE
    alpha = np.sin(omega) / (2 * q)
    mid = -2 * np.cos(omega)
    return signal.lfilter([1 + alpha*a, mid, 1 - alpha*a],
                          [1 + alpha/a, mid, 1 - alpha/a], pcm, axis=0)


def lowpass(pcm, hz):
    return signal.sosfilt(signal.butter(3, hz, fs=RATE, output="sos"), pcm, axis=0)


def zen():
    """Original 48 s D-major miniature. Place notes and tails on a circular bus."""
    rng = np.random.default_rng(706)
    length = 48 * RATE
    stereo = np.zeros((length, 2))
    tau = 2 * np.pi

    def place(at, wave, pan):
        start = round(at * RATE) % length
        n = min(len(wave), length - start)
        angle = (1 + pan) * np.pi / 4
        data = wave[:, None] * [np.cos(angle), np.sin(angle)]
        stereo[start:start+n] += data[:n]
        stereo[:len(data)-n] += data[n:]

    def hz(note):
        return 440 * 2 ** ((note - 69) / 12)

    # Dmaj9, Bm9, Gmaj9, A6sus4. Open bass and close upper voices.
    chords = [(38, 45, 54, 61, 64), (35, 42, 50, 57, 61),
              (31, 43, 54, 57, 59), (33, 45, 52, 54, 62)]
    # Each pad straddles both adjacent chords with 4 s equal-power fades.
    t = np.arange(16 * RATE) / RATE
    envelope = np.sin(np.pi/2 * np.minimum(1, np.minimum(t, 16-t) / 4))
    for bar, chord in enumerate(chords):
        for i, note in enumerate(chord):
            for side in (-1, 1):
                freq = hz(note) * (1 + side * (.00065 + i * .00023))
                phase = tau * freq * t + rng.uniform(0, tau) + .3 * np.sin(t * .65 + i)
                swell = .84 + .16 * np.sin(t * .49 + rng.uniform(0, tau))
                wave = sum(level * np.sin(k * phase) * swell**k
                           for k, level in enumerate([1, .32, .13, .05], 1))
                pan = side * (.12 if i == 0 else .52 + .05*i)
                place(12*bar - 2, lowpass(wave, 820) * envelope * (.175 - .017*i), pan)
                if bar >= 2 and i >= 2:
                    clock = 12*bar - 2 + t
                    bloom = np.sin(np.pi * np.clip((clock - 24) / 20, 0, 1))**2
                    shimmer = (np.sin(2*phase) + .18*np.sin(4*phase)) * swell
                    place(12*bar - 2, shimmer * envelope * bloom * (.175 - .017*i) * 10**(-18/20), -pan)

    # Felt strikes. Keep the attack soft and let the upper partials die first.
    phrases = [
        [(1.1, 62), (2.45, 69), (4.7, 76), (8.1, 73), (9.4, 69)],
        [(.65, 59), (3.05, 66), (4.4, 69), (7.8, 74), (10.3, 73)],
        [(1.5, 55), (2.8, 62), (5.35, 69), (6.15, 71), (9.9, 66)],
        [(.9, 57), (2.25, 64), (4.9, 69), (8.2, 66), (10.6, 64)],
    ]
    t = np.arange(10 * RATE) / RATE
    hammer = signal.butter(2, [300, 1200], "bandpass", fs=RATE, output="sos")

    def strike(at, note, velocity):
        wave = np.zeros_like(t)
        for k, level, decay in [(1, 1, 1.58), (2, .42, .75), (3, .19, .33), (4, .09, .16)]:
            phase = tau * hz(note) * k * (1 + .00015*k*k) * t
            strings = sum(np.sin(phase * 2**(cents/1200)) for cents in (-.4, .4))
            wave += .5 * level * velocity**k * np.exp(-t / decay) * strings
        wave *= (1 - np.exp(-t / .012)) * np.minimum(1, 10 - t)
        noise = signal.sosfilt(hammer, rng.standard_normal(RATE//6))
        wave[:len(noise)] += .24 * velocity * noise * np.exp(-t[:len(noise)] / rng.uniform(.010, .018))
        place(at, lowpass(wave, 3200) * .42, rng.uniform(-.39, .39))

    for bar, notes in enumerate(phrases):
        # Slightly roll the fifth in B minor and the third in the closing bar.
        for index, (beat, note) in enumerate(notes):
            at = bar*12 + beat + rng.uniform(-.065, .065)
            strike(at, note, rng.uniform(.74, 1))
            if (bar, index) in ((1, 3), (3, 3)):
                strike(at + rng.uniform(.015, .033), note - (7 if bar == 1 else 4), .52)

    for bar, note in enumerate((69, 66, 71, 64)):
        bowl = sum(g * np.sin(tau * hz(note) * k * t) * np.exp(-t/d)
                   for k, g, d in [(1, 1, 2.6), (1.004, .34, 2.2), (2.01, .25, 1.7), (2.76, .09, 1.2)])
        place(12*bar - .8, .075 * bowl * (1 - np.exp(-t/.57))**2 * np.minimum(1, 10-t),
              .45 * (-1)**bar)

    # Three full swells on a circular pink-noise bed, with filter pre-roll.
    t = np.arange(length) / RATE
    air = .5 - .5 * np.cos(tau * t / 16)
    f = np.fft.rfftfreq(length, 1/RATE)
    for side in (-.74, .74):
        noise = np.fft.rfft(rng.standard_normal(length)) / np.sqrt(np.maximum(50, f))
        pink = np.pad(np.fft.irfft(noise), (RATE, 0), mode="wrap")
        breeze = (lowpass(pink, 1800) - lowpass(pink, 310))[RATE:]
        place(0, breeze * .008 * (.25 + air) / np.std(breeze), side)

    # Circular convolution carries the room through the seam. The dry center
    # anchors headphone width and keeps the harmony intact on mono speakers.
    t = np.arange(3 * RATE) / RATE
    for channel in range(2):
        ir = lowpass(rng.standard_normal(len(t)), 4200) * np.exp(-6.91 * t / 2.65)
        ir[:round(.032 * RATE)] = 0
        wet = np.fft.irfft(np.fft.rfft(stereo[:, channel]) * np.fft.rfft(ir, n=length))
        stereo[:, channel] += .24 * wet * np.std(stereo[:, channel]) / np.std(wet)
    # Filter through a full second of pre-roll to settle the biquad.
    guarded = np.pad(stereo, ((RATE, RATE), (0, 0)), mode="wrap")
    guarded = bell(guarded, 345, 1.5, .9)
    guarded = bell(guarded, 2200, -2, .72)
    info = encode("zen-loop.mp3", guarded, -20.75, ["-b:a", "64k"])
    return {**info, "loopStart": 1, "loopEnd": 49}


def deess(dry, max_db=4.5):
    """Control sibilant energy relative to the rest of the voice, on a 1 ms grid."""
    sos = signal.butter(3, [5000, 8500], "bandpass", fs=RATE, output="sos")
    band = signal.sosfiltfilt(sos, dry)
    hop = RATE // 1000

    def power(x):
        blocks = np.pad(x, (0, -len(x) % hop)).reshape(-1, hop)
        return np.convolve(np.mean(blocks**2, axis=1), np.ones(7)/7, mode="same")

    high = power(band)
    ratio = high / (power(dry) + 1e-10)
    target = max_db * np.clip((ratio - .12) / .32, 0, 1) * np.clip(high / 1e-5, 0, 1)
    attack, release = np.exp(-1 / np.array([4., 75.]))
    envelope = np.empty_like(target)
    reduction = 0.
    for i, db in enumerate(target):
        coef = attack if db > reduction else release
        reduction = db + coef * (reduction - db)
        envelope[i] = reduction
    # Keep the release memory across a burst, but bypass voiced frames.
    envelope *= np.clip((ratio - .035) / .08, 0, 1)
    db = np.interp(np.arange(len(dry)), (np.arange(len(target)) + .5)*hop, envelope)
    return dry + (10**(-db/20) - 1)*band


def master(take, pack, key):
    """Close-mic warmth and a short common room with no direct impulse."""
    cutoff, warmth, boost = {
        "en-f": (82, 225, 1.55), "en-m": (78, 265, -2.6),
        "yue-f": (82, 215, 1.4), "yue-m": (88, 185, .5)
    }[pack]
    hp = signal.butter(2, cutoff, "highpass", fs=RATE, output="sos")
    dry = bell(signal.sosfilt(hp, take), warmth, boost, .85)
    if pack == "en-f":
        # RBJ high shelf at 6 kHz (RATE / 4), slope 1, gain -0.8 dB.
        a = 10 ** (-.8 / 40)
        s = np.sqrt(2 * a)
        dry = signal.lfilter(a * np.array([a+1+s, -2*(a-1), a+1-s]),
                             [a+1+s, 2*(a-1), a+1-s], dry)
    if pack == "yue-m":
        dry = bell(dry, 3600, 1, .9)
    if pack == "en-m":
        dry = bell(dry, 6200, -1.1, 1.2)
    dry = np.pad(deess(dry, 5.5 if pack == "en-m" else 4.5), (0, round(.320 * RATE)))
    rng = np.random.default_rng(432)
    t = np.arange(round(.45 * RATE)) / RATE
    ir = .032 * rng.normal(size=len(t)) * np.exp(-6.91 * t / .45)
    ir[t < .012] = 0
    for ms, level in [(13, .68), (21, -.48), (32, .37), (44, .21), (63, -.14)]:
        ir[round(ms * RATE / 1000)] += level
    wet = signal.fftconvolve(dry, lowpass(ir, 3200))[:len(dry)]
    mix = dry + .07 * np.sqrt(np.sum(dry**2) / np.sum(wet**2)) * wet
    # Preserve 250 ms of headroom in the three-second side change. Only
    # HiuGaai's room decay reaches this limit. Never trim the recorded words.
    if key == "switch_sides":
        limit = round(2.4 * RATE)
        assert len(take) + round(.07 * RATE) <= limit
        mix = mix[:limit]
    fade = round(.070 * RATE)
    mix[-fade:] *= .5 + .5 * np.cos(np.linspace(0, np.pi, fade))
    return mix


def phrasing(take, boundaries, key, pack):
    # Work from actual quiet intervals. Synthesizer marks include trailing silence.
    pauses = {"halfway": (.47,), "left_10s": (.45,), "switch_right": (.53,),
              "halfway_routine": (.61,), "left_2": (.56,), "last_stretch": (.64,),
              "preview": (.68, .73), "complete": (.75,)}
    if pack == "en-m":
        # The soft /ft/ in "left" adds perceived space before the next word.
        pauses.update(left_10s=(.35,), complete=(.74,))
    active = np.flatnonzero(np.abs(take) > .0015)
    if not active.size:
        raise ValueError("Silent recording")
    first, last = max(0, active[0]-480), active[-1]+480
    if boundaries:
        # Count quiet consonant tails toward the perceived pause. Edit only
        # the silent middle and leave at least 180 ms around the two words.
        hop = RATE // 100
        rms = np.sqrt(np.mean(take[:len(take)//hop*hop].reshape(-1, hop)**2, axis=1))
        voiced = np.flatnonzero(rms > .025*np.percentile(rms, 98)) * hop
    for index in reversed(np.flatnonzero(np.diff(active) > .08*RATE)):
        left, right = active[index:index+2]
        gap = right - left
        mid = (left + right)//2
        seconds = next((pause for b, pause in zip(boundaries, pauses.get(key, ()))
                        if left <= b <= right), None)
        if seconds is not None:
            split = np.searchsorted(voiced, mid)
            heard = voiced[split] - voiced[split-1] - hop
            change = max(round(.18*RATE) - gap, round(seconds*RATE) - heard)
        elif pack == "yue-m" and "，" in PHRASES[key][1] and .22*RATE < gap < .60*RATE:
            # Leave more breathing room at WanLung's existing clause breaks.
            change = round(.10*RATE)
        elif gap > .850*RATE:
            change = round(.65*RATE) - gap
        else:
            continue
        if change < 0:
            start = mid + change//2
            take = np.concatenate((take[:start], take[start-change:]))
        elif change:
            take = np.concatenate((take[:mid], np.zeros(change), take[mid:]))
        last += change
    take = take[first:last].copy()
    take[:120] *= np.linspace(0, 1, 120)
    return take


def level_cues(takes):
    """Apply one gain per cue, preserving articulation and intra-phrase dynamics."""
    levels = {key: loudness(take) for key, take in takes.items()}
    center = np.median(list(levels.values()))
    for key, db in levels.items():
        delta = db - center
        takes[key] *= 10**((np.clip(delta * .1, -.25, .25) - delta) / 20)


def voice_sprite(pack, path, marks):
    # Service offsets are in 100 ns ticks, at native speech speed.
    raw = subprocess.check_output(["ffmpeg", "-loglevel", "error", "-i", str(path),
                                   "-ar", str(RATE), "-ac", "1", "-f", "f32le", "-"])
    samples = np.frombuffer(raw, dtype="<f4")
    pending = iter(marks)
    takes = {}
    for key in PHRASES:
        # Keep the internal pause in multi-sentence cues.
        sentence = next(pending)
        text = sentence["text"]
        start = sentence["offset"]
        boundaries = []
        target = spoken_line(pack, key)
        while text != target and target.startswith(text):
            sentence = next(pending)
            if pack != "yue-f":
                boundaries.append(round((sentence["offset"] - start) * RATE / 1e7))
            text += (" " if target.startswith(text + " ") else "") + sentence["text"]
        if text != target:
            raise ValueError(f"Unexpected sentence in {pack}/{key}: {text!r}")
        end = sentence["offset"] + sentence["duration"]
        take = samples[round(start * RATE / 1e7):round(end * RATE / 1e7)]
        takes[key] = master(phrasing(take, boundaries, key, pack), pack, key)
    if next(pending, None):
        raise ValueError("Unconsumed sentence")

    level_cues(takes)
    gap = np.zeros(round(.1 * RATE))
    parts = [np.zeros(RATE // 10)]
    cursor = len(parts[0])
    cues = {}
    for key, take in takes.items():
        end = cursor + len(take)
        cues[key] = {"start": cursor / RATE, "end": end / RATE}
        parts.extend((take, gap))
        cursor = end + len(gap)
    # Mono speech is duplicated into both Web Audio channels (+3 LU).
    # A file-wide 36k ABR spends too many bits on the room tails. Target
    # ~36 kbps on active speech with VBR, retaining the full sibilance band.
    quality = {"en-m": "7.0", "yue-m": "8.4"}.get(pack, "8.2")
    options = ["-compression_level", "0", "-q:a", quality, "-cutoff", "8800"]
    info = encode(f"voice-{pack}.mp3", np.concatenate(parts), -18.5, options)
    voice, rate, pitch = VOICES[pack]
    return {**info, "voice": voice, "rate": rate, "pitch": pitch, "tempo": 1,
            "playbackRate": 1, "cues": cues}


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    sources = asyncio.run(download())
    voices = {pack: voice_sprite(pack, *source) for pack, source in sources.items()}
    manifest = {"sourceHash": source_hash(PHRASES), "voices": voices, "music": zen()}
    (DEST / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")) + "\n", "utf8", newline="\n")


if __name__ == "__main__":
    main()
