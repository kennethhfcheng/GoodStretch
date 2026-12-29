"""Single public inventory for HTML, file: playback, the PWA and Android."""

import json
import hashlib
import re
import shutil

MOVE = r"(?:E11-(?:heel-tap|full-reach)|E(?:0[1-9]|10|12)|S0[1-6]|U0[1-4])"
MOTION_NAME = (
    rf"(?:player\.js|manifest\.json|LICENSES\.txt|(?:female/)?{MOVE}(?:\.mp4|-(?:poster|form)\.webp))"
)
MEDIA = {"src": ".mp4", "poster": "-poster.webp", "formStill": "-form.webp"}
STATIC = ("player.js", "manifest.json", "LICENSES.txt")


def local(root, name):
    path = root.resolve() / "motion" / name
    if path.is_symlink() or path.resolve() != path or path.parent.is_symlink():
        raise ValueError(f"Unsafe media link {name}")
    return path


def public(root, name):
    if not re.fullmatch(MOTION_NAME, name):
        raise ValueError(f"Non-public media {name}")
    return local(root, name)


# Anatomical side of the moving or loaded limb, from the rig solves.
WORKING_SIDE = {
    **dict.fromkeys(("E05","E06","E07","E08","E09","E11-full-reach","E11-heel-tap","E12","S01","S06"),"right"),
    **dict.fromkeys(("S02","S03","U03"),"left"),
}
FORM_SIDE = {"E09": "right", "S02": "left", "S03": "left", "S06": "right"}
# Independently audited legacy illustrations. The freestanding S02 stance
# differs from both the wall-supported clip and its extracted still.
ART_SIDE = {
    **dict.fromkeys(("E05", "E06", "E07", "E08", "E09", "E11-full-reach",
                     "E11-heel-tap", "E12", "S01", "S02", "S06"), "right"),
    "S03": "left", "U03": "left",
}

# Each figure may have different working sides for video, still and artwork.
FIGURE_SIDES = {
    "male": (WORKING_SIDE, FORM_SIDE, ART_SIDE),
    "female": (dict(WORKING_SIDE), dict(WORKING_SIDE), {}),
}


def media_paths(clips):
    return sorted(item[k] for clip in clips.values()
                  for item in (clip, *clip.get("figures", {}).values()) for k in MEDIA if k in item)


HOLD_EXTENSIONS = {"E03": ["hug-30"], "E06": ["kneel-30"]}


def assign_variants(root, data):
    editorial = json.loads((root / "data/motion/editorial.json").read_text("utf8"))
    cards = [
        m
        for group in [
            *data["weeks"],
            *data["skiProgram"]["phases"],
            data["gentleDay"],
            data["postureProgram"],
        ]
        for m in group["moves"]
    ]
    missing = {id(m) for m in cards}
    for code, meta in editorial.items():
        for path, variant in meta["sources"].items():
            m = data
            for part in path[1:].split("/"):
                m = m[int(part)] if isinstance(m, list) else m[part]
            if m["id"] != code or id(m) not in missing or not re.fullmatch("[a-z0-9-]+", variant):
                raise ValueError(f"Invalid scheduled variant at {path}")
            m["variant"] = variant
            missing.remove(id(m))
    if missing:
        raise ValueError("Missing scheduled variant")


def manifest(root, media_root=None):
    media_root = media_root or root / "assets"
    specs = scheduled(root)
    registry = json.loads((root / "data/motion/registry.json").read_text("utf8"))
    if registry.keys() != SCHEDULE.keys():
        raise ValueError("Incomplete Male motion inventory")
    scenes = json.loads((root / "data/motion/scenes.json").read_text())["variants"]
    dwell = {s["variantId"]: s["dwellFrames"] / 30 for s in scenes}
    required_stills = {"E01", "E09", "S02", "S03", "S06"}
    result = {}
    for key, entry in registry.items():
        if not re.fullmatch(MOVE, key):
            raise ValueError(key)
        if key.startswith("E11-") and key[4:] != entry["variant"]:
            raise ValueError("E11 path and prescription mismatch")
        spec = specs[key]
        if entry["variant"] != spec["id"]:
            raise ValueError(f"Unscheduled variant for {key}")
        clip = dict(duration=spec["duration"], variant=spec["id"], phases=[], labels={})
        if key in WORKING_SIDE:
            clip["workingSide"] = WORKING_SIDE[key]
        if key in HOLD_EXTENSIONS:
            clip["compatibleVariants"] = HOLD_EXTENSIONS[key]
            variants = json.loads((root / "data/motion/prescriptions.json").read_text("utf8"))["exercises"][key][
                "variants"
            ]
            (candidate,) = [v for v in variants if v["id"] in HOLD_EXTENSIONS[key]]
            extra = candidate["duration"] - spec["duration"]
            if (
                extra <= 0
                or extra % 5
                or any(
                    candidate[k] != spec[k] for k in ("camera", "contact", "active", "stabilizer", "arrows")
                )
            ):
                raise ValueError(f"Incompatible mechanics for {key}")
            shift = 0
            for a, b in zip(spec["phases"], candidate["phases"], strict=True):
                start = a["start"] + shift
                if a["action"] == "breathe":
                    shift = extra
                if b != dict(a, start=start, end=a["end"] + shift):
                    raise ValueError(f"Only breathing duration may change for {key}")
            clip["extendHoldSeconds"] = extra
        for field, suffix in MEDIA.items():
            if field == "formStill" and field not in entry and key not in required_stills:
                continue
            path = public(media_root, key + suffix)
            if hashlib.sha256(path.read_bytes()).hexdigest() != entry[field]:
                raise ValueError(f"Unverified {path.name}")
            clip[field] = "motion/" + path.name
            if field == "formStill" and key in FORM_SIDE:
                clip["formStillWorkingSide"] = FORM_SIDE[key]
        for phase in spec["phases"]:
            start, end, action = (phase[k] for k in ("start", "end", "action"))
            if key.startswith("E11-") and action == "return":
                release = start + dwell[spec["id"]]
                clip["phases"].append([start, release, "tap" if key.endswith("tap") else "hold"])
                start = release
            clip["phases"].append([start, end, action])
        for _, _, action in clip["phases"]:
            clip["labels"][action] = label(key, action)
        result[key] = clip
    # The top-level entry remains the legacy Male clip. The Female record
    # shares only the timing, never paths, fallbacks or side metadata.
    female = root / "data/motion/registry_female.json"
    if female.is_file():
        registry = json.loads(female.read_text("utf8"))
        if registry.keys() != result.keys():
            raise ValueError("Invalid female motion inventory")
        working, still, _ = FIGURE_SIDES["female"]
        for key, entry in registry.items():
            clip = result[key]
            if entry["variant"] != clip["variant"]:
                raise ValueError(f"Female variant mismatch for {key}")
            if "workingSide" in clip:
                if working.get(key) not in ("left", "right") or still.get(key) not in ("left", "right"):
                    raise ValueError(f"Missing Female workingSide metadata for {key}")
            item = {k:v for k,v in clip.items() if k not in (*MEDIA, "workingSide","formStillWorkingSide")}
            if key in working:
                item["workingSide"] = working[key]
            if key in still:
                item["formStillWorkingSide"] = still[key]
            for field, suffix in MEDIA.items():
                name = "female/" + key + suffix
                if hashlib.sha256(public(media_root, name).read_bytes()).hexdigest() != entry[field]:
                    raise ValueError(f"Unverified {name}")
                item[field] = "motion/" + name
            clip["figures"] = {"female":item}
    return result


def paths(root):
    # Recheck the bytes that will actually be packaged, even after a separate web build.
    clips = manifest(root, root / "dist")
    generated = public(root / "dist", "manifest.json")
    if json.loads(generated.read_text("utf8")) != clips:
        raise ValueError("Stale motion manifest. Run npm run build.")
    return sorted(
        ["motion/" + name for name in STATIC]
        + media_paths(clips)
    )


def generate(root, target):
    clips = manifest(root)
    payload = json.dumps(clips, separators=(",", ":"))
    player = (root / "web/src/ui/motion-player.js").read_text("utf8")
    if player.count("/*FILE_MANIFEST*/{}") != 1:
        raise ValueError("Missing file playback manifest slot")
    (target / "motion/female").mkdir(parents=True)
    for name, text in (("manifest.json", payload), ("player.js", player.replace("/*FILE_MANIFEST*/{}", payload))):
        public(target, name).write_bytes(text.encode("utf8"))
    keys = media_paths(clips)
    digest = hashlib.sha256(payload.encode())
    shutil.copyfile(public(root / "assets", "LICENSES.txt"), public(target, "LICENSES.txt"))
    for path in keys:
        name = path.removeprefix("motion/")
        source = public(root / "assets", name)
        shutil.copyfile(source, public(target, name))
        digest.update(source.read_bytes())
    return keys, digest.hexdigest()[:12]


SCHEDULE = {
    "E01": "wall",
    "E02": "standard",
    "E03": "hug-25",
    "E04": "standard",
    "E05": "standard",
    "E06": "kneel-20",
    "E07": "bent",
    "E08": "early",
    "E09": "beside-hips",
    "E10": "progressed",
    "E11-heel-tap": "heel-tap",
    "E11-full-reach": "full-reach",
    "E12": "opposites",
    "S01": "split",
    "S02": "fingertip-wall",
    "S03": "phase1-knee-20",
    "S04": "static",
    "S05": "alternating",
    "S06": "standard",
    "U01": "wall",
    "U02": "swimmer",
    "U03": "open-book",
    "U04": "wall",
}


def scheduled(root):
    rx = json.loads((root / "data/motion/prescriptions.json").read_text("utf8"))["exercises"]
    data = json.loads((root / "web/data/exercises.json").read_text("utf8"))
    editorial = json.loads((root / "data/motion/editorial.json").read_text("utf8"))
    result = {}
    for key, name in SCHEDULE.items():
        code = key[:3]
        pointers = [ptr for ptr, v in editorial[code]["sources"].items() if v == name]
        if not pointers:
            raise ValueError(f"No scheduled source for {key} {name}")
        for pointer in pointers:
            item = data
            for part in pointer[1:].split("/"):
                item = item[int(part)] if isinstance(item, list) else item[part]
            if item["id"] != code:
                raise ValueError(f"Invalid schedule pointer {pointer} for {code}")
        spec = next(v for v in rx[code]["variants"] if v["id"] == name)
        for phase in spec["phases"]:
            label(key, phase["action"])
        result[key] = spec
    return result


LABELS = {
    "both": "Both Feet",
    "hover-L": "Hover Left",
    "hover-R": "Hover Right",
    "march": "March",
    "press": "Press",
    "raise": "Raise",
    "release": "Release",
    "rise-L": "Rise Left",
    "rise-R": "Rise Right",
    "settle-L": "Settle Left",
    "settle-R": "Settle Right",
    "step-L": "Step Left",
    "step-R": "Step Right",
    "bound-L": "Bound Left",
    "stick-L": "Stick Left",
    "bound-R": "Bound Right",
    "stick-R": "Stick Right",
    "stack": "Setup",
    "cat": "Cat Arch",
    "round": "Hold Cat",
    "cow": "Cow Arch",
    "gentle": "Hold Cow",
    "neutral": "Neutral",
    "open-exhale": "Open \u00b7 Exhale",
    "close-inhale": "Close \u00b7 Inhale",
    "slide": "Slide Down",
    "breathe": "Breathe",
    "stand": "Stand Up",
    "lower": "Lower",
    "drive": "Drive Up",
    "Y": "Y Reach",
    "T": "T Sweep",
    "W": "W Squeeze",
    "behind": "Behind Back",
    "return-Y": "Return to Y",
    "brace": "Brace",
    "close": "Close",
    "draw": "Draw In",
    "ease": "Ease Out",
    "exhale": "Exhale",
    "extend": "Extend",
    "flatten": "Flatten",
    "glide": "Glide",
    "hinge": "Hinge",
    "hold": "Hold",
    "inhale": "Inhale",
    "level": "Level",
    "lift": "Lift",
    "open": "Open",
    "pause": "Pause",
    "reach": "Reach",
    "reset": "Reset",
    "retract-lengthen": "Retract and Lengthen",
    "return": "Return",
    "set": "Setup",
    "tap": "Tap",
    "tuck": "Tuck",
    "tuck-lift": "Tuck and Lift",
}


def label(key, action):
    if action == "slide" and key == "U01":
        return "Slide Up"
    if action == "lower" and key == "S01":
        return "Lower \u00b7 4s"
    if action == "lower" and key == "E11-full-reach":
        return "Reach"
    if action not in LABELS or not LABELS[action].strip():
        raise ValueError(f"Missing phase label for {key} {action}")
    return LABELS[action]
