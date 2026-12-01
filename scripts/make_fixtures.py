#!/usr/bin/env python3
"""Deterministic audio fixtures for M19-T03 — known ground truth, locally
synthesized, no network and no binary blobs in the repo.

  clicks <out.wav> <start_s> <interval_s> <count>  -> click track
  speech <out.wav> <text>                          -> flite TTS (system libflite)
  noise  <out.wav> <seconds>                       -> white noise (seeded)
"""
import ctypes
import json
import sys

SR = 22050


def clicks(out: str, start: float, interval: float, count: int) -> dict:
    import numpy as np
    import soundfile as sf

    dur = start + interval * count + 0.5
    y = np.zeros(int(SR * dur), dtype=np.float32)
    t = np.arange(int(SR * 0.02)) / SR
    click = np.sin(2 * np.pi * 1000 * t) * np.exp(-t * 300)
    times = [start + interval * i for i in range(count)]
    for b in times:
        i = int(b * SR)
        y[i : i + len(click)] += click
    sf.write(out, y, SR)
    return {"written": out, "ground_truth_beats": times, "tempo": 60.0 / interval}


def speech(out: str, text: str) -> dict:
    # flite synthesis through the system libraries — no CLI binary needed
    for lib in ["libflite.so.1", "libflite_usenglish.so.1", "libflite_cmulex.so.1", "libflite_cmu_us_slt.so.1"]:
        ctypes.CDLL(lib, mode=ctypes.RTLD_GLOBAL)
    flite = ctypes.CDLL("libflite.so.1")
    slt = ctypes.CDLL("libflite_cmu_us_slt.so.1")
    flite.flite_init()
    slt.register_cmu_us_slt.restype = ctypes.c_void_p
    voice = slt.register_cmu_us_slt(None)
    flite.flite_text_to_wave.restype = ctypes.c_void_p
    flite.flite_text_to_wave.argtypes = [ctypes.c_char_p, ctypes.c_void_p]
    w = flite.flite_text_to_wave(text.encode(), ctypes.c_void_p(voice))
    if not w:
        return {"error": "flite synthesis returned no wave"}
    flite.cst_wave_save_riff.argtypes = [ctypes.c_void_p, ctypes.c_char_p]
    flite.cst_wave_save_riff(ctypes.c_void_p(w), out.encode())
    return {"written": out, "text": text}


def noise(out: str, seconds: float) -> dict:
    import numpy as np
    import soundfile as sf

    rng = np.random.default_rng(20261201)  # fixed seed — deterministic fixture
    y = rng.standard_normal(int(SR * seconds)).astype(np.float32) * 0.1
    sf.write(out, y, SR)
    return {"written": out, "seconds": seconds, "seed": 20261201}


def main() -> int:
    cmd = sys.argv[1]
    if cmd == "clicks":
        out = clicks(sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), int(sys.argv[5]))
    elif cmd == "speech":
        out = speech(sys.argv[2], sys.argv[3])
    elif cmd == "noise":
        out = noise(sys.argv[2], float(sys.argv[3]))
    else:
        print("usage: make_fixtures.py clicks|speech|noise ...", file=sys.stderr)
        return 2
    print(json.dumps(out))
    return 0 if "error" not in out else 1


if __name__ == "__main__":
    sys.exit(main())
