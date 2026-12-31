"""Isolated CPU renderer. Run via build_audio.py using kokoro-onnx 0.7.0 + onnx."""
import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as rt
from kokoro_onnx import Kokoro

from audio_phrases import lines

ROOT = Path(__file__).resolve().parents[1]
LAB = ROOT / "outputs/audio-lab/v2-r1"
MODEL = LAB / "model/kokoro-v1.0.int8.onnx"
BANK = LAB / "model/voices-v1.0.bin"
CACHE = ROOT / "assets_src/audio/kokoro"
STYLES = {
    "en-f": ({"af_nicole": .60, "af_heart": .40}, .89),
    "en-m": ({"am_echo": .74, "af_nicole": .26}, .86),
}


def timed_model():
    # The stock INT8 export already computes duration for its synthesizer.
    # Expose it as a second output so we can edit punctuation in silence.
    graph = onnx.load(MODEL)
    graph.graph.node.append(onnx.helper.make_node("Identity", ["/encoder/Gather_output_0"], ["duration"]))
    graph.graph.output.append(onnx.helper.make_tensor_value_info("duration", onnx.TensorProto.INT64, [None]))
    path = CACHE / "kokoro-timed.onnx"
    onnx.save(graph, path)
    return path


def main():
    CACHE.mkdir(exist_ok=True, parents=True)
    identity = ["kokoro-onnx-v1.0-int8-en-us-timed", *(hashlib.sha256(p.read_bytes()).hexdigest()
                                              for p in (MODEL, BANK))]
    engine = None
    for pack, (weights, speed) in STYLES.items():
        paths = {}
        for key, (text, _) in lines().items():
            # Synthesize each prompt independently for a natural sentence ending.
            # Echo elides the first pause here. Ask for a sentence boundary,
            # then restore the script's comma duration in the silence.
            if pack == "en-m" and key == "form_S03":
                text = text.replace(", ", ". ", 1)
            # Empty final field keeps existing standalone cache keys compatible.
            digest = hashlib.sha256(json.dumps([identity, weights, speed, text, ""]).encode()).hexdigest()
            path = CACHE / (digest + ".npy")
            if not path.exists() or not path.with_suffix(".json").exists():
                if engine is None:
                    opt = rt.SessionOptions()
                    opt.intra_op_num_threads = 5
                    opt.inter_op_num_threads = 1
                    opt.log_severity_level = 3
                    session = rt.InferenceSession(str(timed_model()), opt, providers=["CPUExecutionProvider"])
                    engine = Kokoro.from_session(session, str(BANK))
                style = sum(engine.get_voice_style(v) * w for v, w in weights.items())
                samples, rate, stamps = engine.create_timed(text, voice=style, speed=speed, lang="en-us")
                breaks = [(s.start, stamps[i+1].end if i+1 < len(stamps) and stamps[i+1].phoneme == " " else s.end)
                          for i, s in enumerate(stamps) if s.phoneme in ".,;"][:-1]
                if len(breaks) != sum(c in ".,;" for c in text)-1:
                    raise ValueError(f"Missing punctuation in {pack}/{key}: {breaks}")
                path.with_suffix(".json").write_text(json.dumps(breaks), "utf8")
                if rate != 24000 or not samples.size or not np.isfinite(samples).all():
                    raise ValueError(key)
                tmp = path.with_suffix(".tmp.npy")
                np.save(tmp, samples)
                tmp.replace(path)
                print(pack, key, len(samples)/rate, flush=True)
            paths[key] = path.name
        (CACHE / (pack + ".json")).write_text(json.dumps(
            dict(weights=weights, speed=speed, paths=paths)), "utf8")


if __name__ == "__main__":
    main()
