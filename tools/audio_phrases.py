"""Ordered recording script, shared by the audio builder and offline verifier."""
import hashlib
import json
from pathlib import Path


def lines():
    data = Path(__file__).resolve().parents[1] / "web/data"
    cues = json.loads((data / "coaching.json").read_text("utf8"))
    overrides = cues.pop("moveNames", {})
    exercises = json.loads((data / "exercises.json").read_text("utf8"))["exercises"]
    zh = json.loads((data / "locales/zh-Hant.json").read_text("utf8"))["exercises"]
    for key, ex in exercises.items():
        names = overrides.get(key, {})
        en = names.get("en", ex["shortName"])
        yue = names.get("yue", zh[key]["shortName"])
        # The transition chime already announces the change of movement.
        cues[f"move_{key}"] = [f"{en}.", f"{yue}。"]
    return cues


def source_hash(phrases):
    script = json.dumps(phrases, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(script.encode()).hexdigest()
