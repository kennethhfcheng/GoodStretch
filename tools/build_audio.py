"""Build sharded speech using local Kokoro and cached Cantonese Edge takes."""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

import edge_cues
import numpy as np
from scipy import ndimage, signal

from audio_phrases import lines, shards, source_hash

ROOT = Path(__file__).resolve().parents[1]
DEST = ROOT / "assets/audio"
CACHE = ROOT / "assets_src/audio"
RATE = 24000
REFERENCE = ROOT / "outputs/audio-lab/v2-r10/pre-encode"
TARGET_LUFS = {"en-f": -18.5, "en-m": -19.5, "yue-f": -20.1, "yue-m": -19.7}
PHRASES = lines()
MUSIC = {"file": "zen-loop.mp3", "bytes": 400749, "duration": 50, "loopStart": 1, "loopEnd": 49,
         "sha256": "da44a82ef2a1763a1c5df32d4899e7133ec4e5d12193869a856ef021e7128ab6"}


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
    gain = target - loudness(pcm) if target is not None else 0
    filters = f"volume={gain:.3f}dB,alimiter=limit=0.72:attack=5:release=55:level=false:latency=true"
    limited = subprocess.check_output(cmd + ["-loglevel", "error", "-af", filters, "-f", "f32le", "-"], input=raw)
    if channels == 1:
        REFERENCE.mkdir(parents=True, exist_ok=True)
        np.save(REFERENCE / (path.stem + ".npy"), np.frombuffer(limited, "<f4"))
    subprocess.run(cmd + ["-loglevel", "error", "-c:a", "libmp3lame", *options, str(path)],
                   input=limited, check=True)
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


def high_shelf(pcm, hz, db):
    """Monotone RBJ high shelf with unit slope and unity DC gain."""
    a = 10 ** (db / 40)
    omega = 2 * np.pi * hz / RATE
    c = np.cos(omega)
    beta = np.sqrt(2*a) * np.sin(omega)
    p, m = a + 1, a - 1
    return signal.lfilter(
        a * np.array([p + m*c + beta, -2*(m + p*c), p + m*c - beta]),
        [p - m*c + beta, 2*(m - p*c), p - m*c - beta], pcm, axis=0)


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


def phrasing(take, text, marks=None, pack=None):
    """Change only quiet gaps, leaving the synthesizer's vowels and consonants intact."""
    active = np.flatnonzero(np.abs(take) > .001)
    if not active.size:
        raise ValueError("Silent cue")
    comma, period = {"yue-f": (260, 460), "yue-m": (280, 480)}.get(pack, (340, 520))
    pauses = [period if c in ".。" else comma for c in re.findall(r"[.,;。，]", text[:-1])]
    # Kokoro supplies token positions. For one Edge take per cue, punctuation
    # separates syllable groups with clear gaps in the 5 ms RMS envelope.
    hop = RATE // 200
    power = np.mean(take[:len(take)//hop*hop].reshape(-1, hop)**2, axis=1)
    frames = np.flatnonzero(power > .0025**2)
    gaps = [((a+1)*hop, b*hop) for a, b in zip(frames, frames[1:]) if b-a >= 9]
    if len(gaps) < len(pauses):
        raise ValueError(f"Missing pause in {text!r}")
    if marks is None:
        cuts = sorted(sorted(gaps, key=lambda g: g[1]-g[0], reverse=True)[:len(pauses)])
    else:
        cuts = []
        for start, end in marks:
            where = (start + end)*RATE/2
            def score(gap):
                lo, hi = gap
                return min(.3*RATE, hi-lo) - 3*max(0, lo-where, where-hi)
            lo, hi = max(gaps, key=score)
            if max(lo-where, where-hi) > .10*RATE:
                raise ValueError(f"No quiet punctuation boundary in {text!r}")
            cuts.append((lo, hi))
    if len(cuts) != len(pauses) or cuts != sorted(set(cuts)):
        raise ValueError(f"Unresolved speech boundaries in {text!r}: {cuts}")
    # Preserve both edges of the quiet interval, fading only its centre.
    parts = []
    offset = max(0, active[0]-480)
    for (lo, hi), ms in zip(cuts, pauses):
        guard = min(960, (hi-lo)//2)
        part = take[offset:lo+guard].astype(float)
        part[-240:] *= np.linspace(1, 0, 240)
        parts.extend([part, np.zeros(ms*24-2*guard)])
        offset = hi-guard
    parts.append(take[offset:active[-1]+481].astype(float))
    for part in parts[::2]:
        part[:120] *= np.linspace(0, 1, 120)
    return np.concatenate(parts)


def master(x, pack):
    """55% soft controls on Kokoro, softdsp2 close-mic controls on Cantonese."""
    def envelope(ms):
        power = ndimage.uniform_filter1d(x*x, round(ms * RATE/1000))
        return 10*np.log10(np.maximum(1e-14, power))

    hk = pack.startswith("yue")
    female = pack.endswith("f")
    if pack == "en-m":
        x = bell(bell(x, 180, 1.25, .85), 3500, -1.1, .8)
    x = signal.sosfilt(signal.butter(2, 72, "highpass", fs=RATE, output="sos"), x)
    if hk:
        x = bell(x, 250 if female else 215, 2.2 if female else 1.8, .85)
        x = bell(x, 3354, -3.2, .80)
    else:
        x = bell(x, 235 if female else 168, .55*(1.8 if female else 1.25), .85)
        x = bell(x, 3180, -2.6*.55, .8)
        x = bell(x, 7850, .55, 1.25)
    x = deess(x, 5.)
    env = envelope(34)
    over = env - (np.percentile(env, 90)-4)
    knee = np.where(over < -5, 0, np.where(over > 5, over, (over+5)**2/20))
    if hk:
        comp = ndimage.uniform_filter1d(np.minimum(4, knee/3), round(.007*RATE))
        trans = np.clip((envelope(3)-envelope(44)-3)*.65, 0, 2.8)
        reduction = comp + ndimage.uniform_filter1d(trans, round(.003*RATE))
    else:
        trans = np.clip((envelope(4)-envelope(44)-3)*.6, 0, 2.4)
        reduction = .55*ndimage.uniform_filter1d(np.minimum(4, knee*.32)+trans, round(.007*RATE))
    x *= 10**(-reduction/20)
    t = np.arange(round((.35 if hk else .32)*RATE))/RATE
    ir = np.random.default_rng(328).normal(size=len(t))*np.exp(-6.91*t/(.35 if hk else .3))
    ir[t < .017] = 0
    x = np.pad(x, (0, len(t)))
    wet = signal.fftconvolve(x, lowpass(ir, 3200 if hk else 3400))[:len(x)]
    x += wet*(.05 if hk else .038)*np.linalg.norm(x)/np.linalg.norm(wet)
    # Retain audible room decay, taper the low-level tail into the shard guard.
    x = x[:max(len(x)-len(t)+1920, np.flatnonzero(abs(x) > .0005)[-1]+480)]
    x[-480:] *= np.linspace(1, 0, 480)
    return x


def tail_lift(dry, x):
    """Use the last voiced frame, excluding room decay and final unvoiced sounds."""
    import parselmouth
    pitch = parselmouth.Sound(dry, sampling_frequency=RATE).to_pitch(
        time_step=.01, pitch_floor=65, pitch_ceiling=425)
    end = pitch.xs()[pitch.selected_array["frequency"] > 0][-1] + .015
    t = np.arange(len(x))/RATE
    env = np.sqrt(np.maximum(1e-14, ndimage.uniform_filter1d(x*x, round(.04*RATE))))
    ref = np.percentile(env, 85)
    lift = np.clip((ref-env)/ref*1.8, 0, 1)
    lift *= np.clip(np.minimum((t-end+.35)/.055, (end+.05-t)/.05), 0, 1)
    return x * 10**(lift*1.5/20)


def room_floor(x, key):
    """Blend in deterministic -65 dBFS room tone only where speech has fallen away."""
    seed = int.from_bytes(hashlib.sha256(key.encode()).digest()[:8])
    floor = lowpass(np.random.default_rng(seed).normal(size=len(x)), 3400)
    floor *= 10**(-65/20) / np.std(floor)
    rms = np.sqrt(np.maximum(1e-18, ndimage.uniform_filter1d(x*x, 960)))
    gain = ndimage.uniform_filter1d(np.clip((.006-rms)/.005, 0, 1), 720)
    gain[:240] *= np.linspace(0, 1, 240)
    gain[-480:] *= np.linspace(1, 0, 480)
    return x + floor*gain


def trim_ready_decay(x):
    """Keep 30 ms beyond the last -60 dBFS frame, preserving every spoken sample."""
    hop = RATE // 200
    frames = x[:len(x)//hop*hop].reshape(-1, hop)
    last = np.flatnonzero(np.mean(frames**2, axis=1) > 1e-6)[-1]
    end = (last+1)*hop + round(.030*RATE)
    if end < len(x):
        x = x[:end].copy()
        x[-480:] *= np.linspace(1, 0, 480)
    return x


def voice_sprite(pack, group, takes, options):
    gap = np.zeros(RATE // 10)
    parts = [gap]
    cursor = len(gap)
    cues = {}
    for key, take in takes.items():
        end = cursor + len(take)
        cues[key] = {"start": cursor / RATE, "end": end / RATE}
        parts.extend((take, gap))
        cursor = end + len(gap)
    filename = f"shared-{pack}.mp3" if group == "shared" else f"ex-{pack}-{group[3:]}.mp3"
    # Individual gains were already matched. Keep unity gain through the limiter.
    pcm = np.concatenate(parts)
    info = encode(filename, pcm, None, options)
    decoded = np.frombuffer(subprocess.check_output(
        ["ffmpeg", "-v", "error", "-i", str(DEST / filename), "-f", "f32le", "-"]), "<f4")
    # LAME can retain up to 47 extra samples of encoder padding at 24 kHz.
    if not 0 <= len(decoded) - len(pcm) < 48:
        raise ValueError(f"Gapless decode failed for {filename}")
    info["duration"] = len(decoded) / RATE
    clips = [decoded[round(c["start"]*RATE):round(c["end"]*RATE)] for c in cues.values()]
    with ThreadPoolExecutor(max_workers=4) as workers:
        for key, db in zip(cues, workers.map(loudness, clips)):
            if not (-20.5 if pack == "yue-f" else -20.1) <= db <= -18.0:
                raise ValueError(f"{filename}/{key} decoded at {db} LUFS")
    return {**info, "cues": cues}


def build_pack(pack, raw, identity, marks=None):
    lang = int(pack.startswith("yue"))
    def prepare(key):
        x = raw[key]
        dry = phrasing(x, PHRASES[key][lang], None if marks is None else marks[key], pack)
        take = master(dry, pack)
        if pack == "en-f":
            take = tail_lift(dry, take)
        else:
            take = bell(take, 2800, -2.2 if pack == "yue-f" else -1.8, .85)
        if pack == "yue-f":
            take = high_shelf(take, 4800, -1.8)
        elif pack == "yue-m":
            take = high_shelf(take, 5000, -1.0)
        level = loudness(take)
        if not np.isfinite(level):
            raise ValueError(f"Invalid level {pack} {key}")
        take *= 10**((TARGET_LUFS[pack]-level)/20)
        # HiuGaai's longest ready pairs otherwise need a 17 s countdown.
        if pack == "yue-f" and key in {"left_2", "left_3", "setup_S03_ankle"}:
            take = trim_ready_decay(take)
        return room_floor(take, pack+key) if lang else take

    with ThreadPoolExecutor(max_workers=4) as pool:
        takes = dict(zip(raw, pool.map(prepare, raw)))
    for key, take in takes.items():
        if key.startswith("mid_") or key in {"halfway_1", "halfway_2", "halfway_3"}:
            if len(take) > 3.5*RATE:
                raise ValueError(f"{pack}/{key} leaves less than 1.5 s before the ten-second reminder")
    longest = max(len(t) for k, t in takes.items() if k.startswith("setup_"))
    for key in ("halfway_routine", "left_3", "left_2", "last_stretch"):
        if (len(takes[key]) + longest)/RATE + .5 + .46 + 1.5 > 15:
            raise ValueError(f"{pack}/{key} exceeds the standard ready window")
    # Per-voice VBR settings include the 23 individual Xing headers and guards.
    quality = {"en-f": 4.7, "en-m": 6.7, "yue-f": 6.9, "yue-m": 6.9}[pack]
    # Spend Nicole's available bits on quiet voiced detail below 8.5 kHz.
    cutoff = "8500" if pack == "en-f" else "10500"
    options = ["-compression_level", "0", "-q:a", str(quality), "-cutoff", cutoff]
    files = {group: voice_sprite(pack, group, {k: takes[k] for k in keys}, options)
             for group, keys in shards(PHRASES).items()}
    total = sum(f["bytes"] for f in files.values())
    seconds = sum(f["duration"] for f in files.values())
    print(pack, total, seconds, flush=True)
    if seconds > 620 or total > 2_500_000:
        raise ValueError(f"{pack} exceeds shipping budget")
    return {**identity, "tempo": 1, "playbackRate": 1,
            "bytes": total, "duration": seconds, "shards": files}


def main():
    if hashlib.sha256((DEST / MUSIC["file"]).read_bytes()).hexdigest() != MUSIC["sha256"]:
        raise ValueError("Restore the locked music loop")
    # praat-parselmouth 0.4.7 is also available in the local audition environment.
    sys.path.append(str(ROOT / "outputs/audio-lab/v2-r7/auditions/work/lib"))
    python = ROOT / "outputs/audio-lab/v2-r1/.venv/Scripts/python.exe"
    subprocess.run([str(python), str(ROOT / "tools/kokoro_cues.py")], check=True)
    voices = {}
    for pack in ("en-f", "en-m"):
        base = CACHE / "kokoro"
        meta = json.loads((base / (pack + ".json")).read_text("utf8"))
        paths = {k: base / path for k, path in meta.pop("paths").items()}
        raw = {k: np.load(path) for k, path in paths.items()}
        marks = {k: json.loads(path.with_suffix(".json").read_text("utf8")) for k, path in paths.items()}
        voices[pack] = build_pack(pack, raw, {"voice": "Kokoro-v1.0-int8", **meta}, marks)
    for pack, (voice, rate, pitch) in edge_cues.VOICES.items():
        raw = asyncio.run(edge_cues.download(pack))
        voices[pack] = build_pack(pack, raw, dict(voice=voice, rate=rate, pitch=pitch))
    if sum(v["bytes"] for v in voices.values()) > 9_400_000:
        raise ValueError("Combined voice budget exceeded")
    manifest = {"sourceHash": source_hash(PHRASES), "voices": voices, "music": MUSIC}
    (DEST / "manifest.json").write_text(json.dumps(manifest, separators=(",", ":")) + "\n", "utf8", newline="\n")
    for pack in voices:
        (DEST / f"voice-{pack}.mp3").unlink(missing_ok=True)


if __name__ == "__main__":
    main()
