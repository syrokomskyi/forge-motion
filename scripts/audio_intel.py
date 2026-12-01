#!/usr/bin/env python3
"""M19-T03 — pinned local audio-intelligence helper.

Invoked ONLY through the forge-motion exec boundary:
  runApproved({binary: <venv-python>, dataArgs:["-c"] or script path}).

Commands:
  probe            -> {"librosa": v, "faster_whisper": v}
  asr   <wav>      -> {"language": str, "segments": [{text,start,end,confidence,words:[{word,start,end,probability}]}]}
  beats <wav>      -> {"tempo": float, "beats": [seconds], "onsets": [seconds]}

All audio is decoded to mono float32 @ 16k (asr) / native sr (beats) with
librosa and passed as numpy arrays — faster-whisper's av path is avoided
(installed av lacks `metadata_errors`), so decode is pinned to librosa.

Confidence is preserved verbatim (avg_logprob / per-word probability);
nothing here decides fact — advisory flags are set by the TS layer.
"""
import json
import sys


def _load(wav: str, sr: int | None):
    import librosa

    y, s = librosa.load(wav, sr=sr, mono=True)
    return y, s


def cmd_probe() -> dict:
    import librosa
    import faster_whisper

    return {"librosa": librosa.__version__, "faster_whisper": faster_whisper.__version__}


def cmd_asr(wav: str, model: str = "tiny") -> dict:
    from faster_whisper import WhisperModel

    y, _ = _load(wav, 16000)
    m = WhisperModel(model, device="cpu", compute_type="int8")
    segments, info = m.transcribe(y, word_timestamps=True)
    return {
        "language": getattr(info, "language", None),
        "segments": [
            {
                "text": s.text,
                "start": round(float(s.start), 6),
                "end": round(float(s.end), 6),
                "confidence": round(float(s.avg_logprob), 6),
                "words": [
                    {"word": w.word, "start": round(float(w.start), 6), "end": round(float(w.end), 6), "probability": round(float(w.probability), 6)}
                    for w in (s.words or [])
                ],
            }
            for s in segments
        ],
    }


def cmd_beats(wav: str) -> dict:
    import librosa

    y, sr = _load(wav, None)
    onsets = librosa.onset.onset_detect(y=y, sr=sr, units="time")
    tempo, frames = librosa.beat.beat_track(y=y, sr=sr)
    beats = librosa.frames_to_time(frames, sr=sr)
    import numpy as np

    return {
        "tempo": round(float(np.atleast_1d(tempo)[0]), 3),
        "beats": [round(float(b), 6) for b in beats],
        "onsets": [round(float(o), 6) for o in onsets],
    }


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: audio_intel.py probe|asr|beats [args]", file=sys.stderr)
        return 2
    cmd = sys.argv[1]
    try:
        if cmd == "probe":
            out = cmd_probe()
        elif cmd == "asr":
            out = cmd_asr(sys.argv[2], *(sys.argv[3:] or []))
        elif cmd == "beats":
            out = cmd_beats(sys.argv[2])
        else:
            print(f"unknown command {cmd}", file=sys.stderr)
            return 2
    except Exception as exc:  # boundary: analysis failure is data, not a crash
        print(json.dumps({"error": f"{type(exc).__name__}: {exc}"}))
        return 1
    print(json.dumps(out))
    return 0


if __name__ == "__main__":
    sys.exit(main())
