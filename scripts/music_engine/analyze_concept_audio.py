#!/usr/bin/env python3
"""Extract lightweight tempo, beat and chroma diagnostics with librosa (no model weights)."""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import librosa
import numpy as np


PITCH_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"]
MAJOR_PROFILE = np.array([6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88])
MINOR_PROFILE = np.array([6.33, 2.68, 3.52, 5.38, 2.60, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17])


def estimate_key(chroma: np.ndarray) -> dict:
    vec = chroma - chroma.mean()
    scored = []
    for mode, profile in (("major", MAJOR_PROFILE), ("minor", MINOR_PROFILE)):
        template = profile - profile.mean()
        for shift, name in enumerate(PITCH_NAMES):
            rotated = np.roll(template, shift)
            corr = float(np.corrcoef(vec, rotated)[0, 1]) if np.std(vec) > 1e-9 else 0.0
            scored.append((corr, name, mode))
    scored.sort(reverse=True)
    return {"key_mode_heuristic": f"{scored[0][1]} {scored[0][2]}",
            "key_profile_score": scored[0][0],
            "key_alternate": f"{scored[1][1]} {scored[1][2]}",
            "key_alternate_score": scored[1][0]}


def analyze(path: Path) -> dict:
    y, sr = librosa.load(path, sr=22_050, mono=True)
    duration = len(y) / sr
    rms = float(np.sqrt(np.mean(y * y)))
    peak = float(np.max(np.abs(y)))
    tempo, beat_times = librosa.beat.beat_track(y=y, sr=sr, units="time", trim=False)
    tempo_value = float(np.asarray(tempo).reshape(-1)[0])
    onset_times = librosa.onset.onset_detect(y=y, sr=sr, units="time", backtrack=False)
    chroma = librosa.feature.chroma_stft(y=y, sr=sr)
    key = estimate_key(chroma.mean(axis=1))
    if len(beat_times) and len(onset_times):
        distances = [float(np.min(np.abs(beat_times - t))) for t in onset_times]
        onbeat_share = sum(d <= 0.10 for d in distances) / len(distances)
    else:
        onbeat_share = None
    return {
        "audio": str(path.resolve()),
        "duration_seconds": round(duration, 3),
        "librosa_version": librosa.__version__,
        "tempo_bpm_heuristic": round(tempo_value, 2),
        "beat_count": int(len(beat_times)),
        "onset_count": int(len(onset_times)),
        "onsets_per_second": round(len(onset_times) / max(duration, 1e-9), 2),
        "onsets_within_100ms_of_beat_share": round(onbeat_share, 3) if onbeat_share is not None else None,
        "mono_rms_dbfs": round(20 * math.log10(max(rms, 1e-12)), 2),
        "peak_dbfs": round(20 * math.log10(max(peak, 1e-12)), 2),
        "percussive_rms_share": round(float(np.linalg.norm(librosa.effects.hpss(y)[1]) / max(np.linalg.norm(y), 1e-12)), 3),
        **key,
        "key_estimator_note": "Krumhansl-style chroma profile heuristic; not a neural or ground-truth key label.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("audio", type=Path, nargs="+")
    parser.add_argument("--out", type=Path, help="Optional JSON output path")
    args = parser.parse_args()
    results = [analyze(path.resolve()) for path in args.audio]
    text = json.dumps(results if len(results) > 1 else results[0], indent=2)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(text + "\n")
    print(text)


if __name__ == "__main__":
    main()
