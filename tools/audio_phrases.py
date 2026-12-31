"""Ordered recording script, shared by the audio builder and offline verifier."""
import hashlib
import json
from pathlib import Path


def lines():
    data = Path(__file__).resolve().parents[1] / "web/data/coaching.json"
    cues = json.loads(data.read_text("utf8"))
    del cues["moveNames"]
    return cues


def shards(phrases):
    groups = {"shared": []}
    for key in phrases:
        kind, _, suffix = key.partition("_")
        group = "ex_" + suffix.split("_")[0] if kind in ("setup", "form", "mid") else "shared"
        groups.setdefault(group, []).append(key)
    return groups


def source_hash(phrases):
    script = json.dumps(phrases, ensure_ascii=False, separators=(",", ":"))
    return hashlib.sha256(script.encode()).hexdigest()
