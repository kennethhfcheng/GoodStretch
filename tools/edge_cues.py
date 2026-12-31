"""Serialized Cantonese synthesis with validated, content-addressed per-cue caching."""
import asyncio
import hashlib
import json
import subprocess
from pathlib import Path

import edge_tts
import numpy as np

from audio_phrases import lines

CACHE = Path(__file__).resolve().parents[1] / "assets_src/audio/edge"
VOICES = {
    "yue-f": ("zh-HK-HiuGaaiNeural", "-10%", "-2Hz"),
    "yue-m": ("zh-HK-WanLungNeural", "-25%", "-1Hz"),
}


def reconcile(path, meta, key, text):
    if hashlib.sha256(path.read_bytes()).hexdigest() != meta["sha256"]:
        raise ValueError("Corrupt recording")
    # One cue may contain several sentences. Validate every boundary, but
    # retain the whole recording between them for contextual intonation.
    marks = meta["marks"]
    if not marks or "".join(m["text"] for m in marks) != text:
        raise ValueError(f"Unexpected sentence in {key}")
    last = 0
    for mark in marks:
        if not mark["text"] or mark["offset"] < max(0, last - 500010) or mark["duration"] <= 0:
            raise ValueError(f"Invalid marks for {key}")
        last = mark["offset"] + mark["duration"]
    raw = subprocess.check_output(["ffmpeg", "-xerror", "-loglevel", "error", "-i", str(path),
                                   "-ar", "24000", "-ac", "1", "-f", "f32le", "-"])
    samples = np.frombuffer(raw, dtype="<f4")
    lo, hi = round(marks[0]["offset"] * .0024), round(last * .0024)
    if hi > len(samples) + 2400 or not np.any(np.abs(samples[lo:hi]) > .0015):
        raise ValueError(f"Truncated recording for {key}")
    return samples[lo:hi]


async def cue(pack, key, text):
    voice, rate, pitch = VOICES[pack]
    digest = hashlib.sha256(json.dumps(["edge", voice, rate, pitch, text]).encode()).hexdigest()
    path = CACHE / (digest + ".mp3")
    meta = path.with_suffix(".json")
    if meta.exists() and path.exists():
        try:
            return reconcile(path, json.loads(meta.read_text("utf8")), key, text)
        except (ValueError, KeyError, TypeError, subprocess.CalledProcessError):
            pass
    attempts = 9
    for attempt in range(attempts):
        try:
            speech = edge_tts.Communicate(text, voice, rate=rate, pitch=pitch, boundary="SentenceBoundary",
                                          max_retries=0, receive_timeout=18)
            data, marks = bytearray(), []
            async for event in speech.stream():
                if event["type"] == "audio":
                    data.extend(event["data"])
                elif event["type"] == "SentenceBoundary":
                    marks.append(event)
            path.write_bytes(data)
            info = dict(marks=marks, sha256=hashlib.sha256(data).hexdigest())
            result = reconcile(path, info, key, text)
            meta.write_text(json.dumps(info, ensure_ascii=False), "utf8")
            print(pack, key, len(result)/24000, len(data), flush=True)
            return result
        except Exception as exc:
            print(pack, key, attempt+1, repr(exc), flush=True)
            if attempt + 1 == attempts:
                raise
            await asyncio.sleep(min(16, 2 ** attempt))


async def download(pack):
    CACHE.mkdir(parents=True, exist_ok=True)
    return {key: await cue(pack, key, yue) for key, (_, yue) in lines().items()}


if __name__ == "__main__":
    for voice_key in VOICES:
        asyncio.run(download(voice_key))
