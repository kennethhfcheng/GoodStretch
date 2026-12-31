"""Single public inventory for HTML, file: playback, the PWA and Android."""

import json
import hashlib
import re
import shutil

MOVE = r"(?:E11-(?:heel-tap|full-reach)|E(?:0[1-9]|10|12)|S0[1-6]|U0[1-4])"
MOTION_NAME = (
    rf"(?:player\.js|manifest\.json|LICENSES\.txt|(?:female/)?(?:bright/)?{MOVE}(?:\.mp4|-poster\.webp))"
)
MEDIA = {"src": ".mp4", "poster": "-poster.webp"}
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


def media_paths(clips):
    return sorted({plate[k] for clip in clips.values() for figure in clip["figures"].values()
                   for plate in (figure, figure.get("bright", {})) for k in MEDIA if k in plate})


def verified_media(root, prefix, key, entry):
    def pair(folder, hashes):
        paths = {}
        for field, suffix in MEDIA.items():
            name = folder + key + suffix
            if hashlib.sha256(public(root, name).read_bytes()).hexdigest() != hashes[field]:
                raise ValueError(f"Unverified {name}")
            paths[field] = "motion/" + name
        return paths

    dim = pair(prefix, entry)
    hashes = entry["bright"]
    bright = pair(prefix + "bright/", hashes)
    bright.update(mp4=bright["src"], sha256=hashes["src"], posterSha256=hashes["poster"])
    return {**dim, "bright": bright}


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
        for phase in spec["phases"]:
            start, end, action = (phase[k] for k in ("start", "end", "action"))
            if key.startswith("E11-") and action == "return":
                release = start + dwell[spec["id"]]
                clip["phases"].append([start, release, "tap" if key.endswith("tap") else "hold"])
                start = release
            clip["phases"].append([start, end, action])
        for _, _, action in clip["phases"]:
            clip["labels"][action] = label(key, action)
        # Keep the top-level Male fields readable by older clients.
        media = verified_media(media_root, "", key, entry)
        clip.update({field: media[field] for field in MEDIA})
        clip["figures"] = {"male": {**clip, **media}}
        result[key] = clip

    female = json.loads((root / "data/motion/registry_female.json").read_text("utf8"))
    if female.keys() != result.keys():
        raise ValueError("Invalid female motion inventory")
    for key, entry in female.items():
        clip = result[key]
        if entry["variant"] != clip["variant"]:
            raise ValueError(f"Female variant mismatch for {key}")
        item = {k:v for k,v in clip.items() if k not in (*MEDIA, "figures")}
        item.update(verified_media(media_root, "female/", key, entry))
        clip["figures"]["female"] = item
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
    licenses_text = public(root / "assets", "LICENSES.txt").read_text("utf8").replace("\r\n", "\n").replace("\r", "\n")
    public(target, "LICENSES.txt").write_bytes(licenses_text.encode("utf8"))
    for path in keys:
        name = path.removeprefix("motion/")
        source = public(root / "assets", name)
        public(target, name).parent.mkdir(exist_ok=True, parents=True)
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
