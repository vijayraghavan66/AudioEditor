#!/usr/bin/env python3
"""Render MIDI lanes with verified samples from this workspace's local catalogue.

Model weights and source audio stay outside Git. Only rendered project audio and
an attribution manifest are written to the requested output directory.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import sqlite3
import subprocess
import tempfile
import wave
from collections import defaultdict
from pathlib import Path

import mido
import numpy as np


ROOT = Path(__file__).resolve().parents[2]
SAMPLE_ROOT = Path(os.environ.get("SAMPLE_CATALOGUE_ROOT", ROOT / "samples")).expanduser().resolve()
DEFAULT_CATALOG = Path(os.environ.get("CINESCORE_SAMPLE_CATALOGUE_DB", SAMPLE_ROOT / "catalog.sqlite")).expanduser().resolve()
SAMPLE_RATE = 48_000


def sample_selection() -> dict:
    try:
        config = json.loads(os.environ.get("CINESCORE_MIDI_SAMPLE_SELECTION", "{}"))
    except json.JSONDecodeError as error:
        raise RuntimeError("CINESCORE_MIDI_SAMPLE_SELECTION must be a JSON object") from error
    required = {"bowed", "bass", "brass", "drums"}
    if not isinstance(config, dict) or not required.issubset(config):
        raise RuntimeError("Configure bowed, bass, brass and drum mappings in CINESCORE_MIDI_SAMPLE_SELECTION")
    for family in ("bowed", "bass", "brass"):
        entry=config[family]
        if not isinstance(entry,dict) or not isinstance(entry.get("instrument"),str) or not isinstance(entry.get("roots"),dict):
            raise RuntimeError(f"Configure instrument and root-note searches for {family}")
    if not isinstance(config["drums"],dict): raise RuntimeError("Configure drum pitch-to-ID mappings")
    return config


def row_by_id(db: sqlite3.Connection, asset_id: str) -> dict:
    db.row_factory = sqlite3.Row
    row = db.execute("SELECT * FROM assets WHERE asset_id=?", (asset_id,)).fetchone()
    if row is None:
        raise ValueError(f"Sample is missing from catalogue: {asset_id}")
    return dict(row)


def catalog_search(db: sqlite3.Connection, instrument: str, root_note: str | None = None,
                   path_like: str | None = None) -> dict:
    clauses = ["instrument=?", "(license LIKE 'CC0%' OR license LIKE 'Royalty-free production-use%')"]
    params: list[str] = [instrument]
    if root_note:
        clauses.append("root_note=?")
        params.append(root_note)
    if path_like:
        clauses.append("relative_path LIKE ?")
        params.append(path_like)
    rows = db.execute(f"SELECT * FROM assets WHERE {' AND '.join(clauses)} ORDER BY relative_path", params).fetchall()
    if not rows:
        raise ValueError(f"No licensed local sample found: {instrument} {root_note or ''}")
    return dict(rows[0])


def source_audio(sample: dict, cache: dict[str, np.ndarray]) -> np.ndarray:
    asset_id = sample["asset_id"]
    if asset_id in cache:
        return cache[asset_id]
    path = SAMPLE_ROOT / sample["relative_path"]
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    if digest != sample["sha256"]:
        raise ValueError(f"SHA-256 mismatch for {asset_id}")
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-i", str(path), "-f", "f32le", "-ac", "2",
        "-ar", str(SAMPLE_RATE), "pipe:1",
    ])
    audio = np.frombuffer(raw, dtype="<f4").reshape(-1, 2).copy()
    cache[asset_id] = audio
    return audio


def nearest_sample(samples: dict[int, dict], midi_pitch: int) -> tuple[int, dict]:
    root = min(samples, key=lambda note: abs(note - midi_pitch))
    return root, samples[root]


def read_midi(path: Path) -> tuple[int, int, list[dict]]:
    midi = mido.MidiFile(path)
    tempo = 500_000
    for track in midi.tracks:
        for msg in track:
            if msg.type == "set_tempo":
                tempo = msg.tempo
                break
    all_tracks = []
    for track_index, track in enumerate(midi.tracks):
        tick = 0
        programs: dict[int, int] = {}
        starts: dict[tuple[int, int], list[tuple[int, int]]] = defaultdict(list)
        notes = []
        for msg in track:
            tick += msg.time
            if msg.type == "program_change":
                programs[msg.channel] = msg.program
            elif msg.type == "note_on" and msg.velocity:
                starts[(msg.channel, msg.note)].append((tick, msg.velocity))
            elif msg.type in ("note_off", "note_on"):
                key = (msg.channel, msg.note)
                if starts[key]:
                    start, velocity = starts[key].pop(0)
                    if tick > start:
                        notes.append({
                            "channel": msg.channel, "pitch": msg.note, "velocity": velocity,
                            "start_ticks": start, "duration_ticks": tick - start,
                            "program": programs.get(msg.channel, 0),
                        })
        if notes:
            all_tracks.append({"index": track_index, "notes": notes, "programs": programs})
    return midi.ticks_per_beat, tempo, all_tracks


def velocity_gain(velocity: int) -> float:
    return (max(1, min(127, velocity)) / 100.0) ** 1.15


def pan_into(dst: np.ndarray, source: np.ndarray, start: int, gain: float, pan: float) -> None:
    n = min(len(source), len(dst) - start)
    if n <= 0:
        return
    left = math.sqrt((1.0 - pan) * 0.5) * math.sqrt(2.0)
    right = math.sqrt((1.0 + pan) * 0.5) * math.sqrt(2.0)
    dst[start:start+n, 0] += source[:n, 0] * (gain * left)
    dst[start:start+n, 1] += source[:n, 1] * (gain * right)


def render_note(sample: np.ndarray, source_pitch: int, note: dict, role: str,
                requested_duration: float) -> np.ndarray:
    semi = note["pitch"] - source_pitch
    rate = 2.0 ** (semi / 12.0)
    if role == "drums":
        duration = min(max(requested_duration, 0.09), 0.85)
        n = min(int(duration * SAMPLE_RATE), int(len(sample) / rate))
    else:
        duration = min(max(requested_duration, 0.06), 1.5)
        n = min(int(duration * SAMPLE_RATE), int(len(sample) / rate))
    if n < 1:
        return np.zeros((0, 2), dtype=np.float32)
    indices = np.minimum((np.arange(n) * rate).astype(np.int64), len(sample) - 1)
    audio = sample[indices].copy()
    t = np.arange(n, dtype=np.float32) / SAMPLE_RATE
    if role == "drums":
        envelope = np.exp(-t * (4.2 if note["pitch"] in (35, 36) else 6.5))
        envelope[:min(n, int(0.002*SAMPLE_RATE))] *= np.linspace(0, 1, min(n, int(0.002*SAMPLE_RATE)), dtype=np.float32)
    else:
        attack = 0.018 if role == "bowed" else 0.006
        release = 0.20 if role == "bowed" else 0.12
        envelope = np.ones(n, dtype=np.float32)
        an = min(n, int(attack * SAMPLE_RATE))
        rn = min(n, int(release * SAMPLE_RATE))
        if an:
            envelope[:an] = np.linspace(0, 1, an, dtype=np.float32)
        if rn:
            envelope[-rn:] *= np.linspace(1, 0, rn, dtype=np.float32)
    audio *= envelope[:, None]
    return audio


def write_wav(path: Path, audio: np.ndarray) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    pcm = np.clip(audio, -0.999, 0.999).astype("<f4").tobytes()
    subprocess.run([
        "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le",
        "-ar", str(SAMPLE_RATE), "-ac", "2", "-i", "pipe:0", "-c:a", "pcm_s24le", str(path),
    ], input=pcm, check=True)


def render(midi_path: Path, output_dir: Path, catalog: Path) -> dict:
    db = sqlite3.connect(catalog)
    db.row_factory = sqlite3.Row
    cache: dict[str, np.ndarray] = {}

    # Instrument labels, note roots and asset IDs come from local configuration.
    selections = sample_selection()
    families = {}
    for family in ("bowed", "bass", "brass"):
        spec = selections[family]
        families[family] = {
            int(pitch): catalog_search(db, spec["instrument"], note, spec.get("pathLike"))
            for note, pitch in spec["roots"].items()
        }
    drums = {int(pitch): row_by_id(db, asset_id) for pitch, asset_id in selections["drums"].items()}
    longbow, bass, brass = families["bowed"], families["bass"], families["brass"]

    tpqn, tempo, tracks = read_midi(midi_path)
    seconds_per_tick = tempo / 1_000_000.0 / tpqn
    end_time = max(
        (n["start_ticks"] + n["duration_ticks"]) * seconds_per_tick
        for track in tracks for n in track["notes"]
    ) + 0.8
    nframes = int(end_time * SAMPLE_RATE)
    mix = np.zeros((nframes, 2), dtype=np.float32)
    track_reports = []
    sources = {}

    for ti, track in enumerate(tracks):
        program = next(iter(track["programs"].values()), 0)
        if any(n["channel"] == 9 for n in track["notes"]):
            role, samples, gain = "drums", drums, 0.72
            label = "Catalogue drum samples"
        elif program == 38:
            role, samples, gain = "bass", bass, 0.52
            label = "Catalogue bass samples"
        elif program == 61:
            role, samples, gain = "brass", brass, 0.40
            label = "Catalogue brass samples"
        else:
            role, samples, gain = "bowed", longbow, 0.34
            label = "Catalogue bowed samples"

        stem = np.zeros_like(mix)
        pan = (-0.35 if role == "bowed" else (0.20 if role == "brass" else 0.0))
        note_count = 0
        for note in track["notes"]:
            pitch = note["pitch"]
            root_pitch, sample_meta = nearest_sample(samples, pitch)
            audio = source_audio(sample_meta, cache)
            duration = note["duration_ticks"] * seconds_per_tick
            rendered = render_note(audio, root_pitch, note, role, duration)
            start = int(note["start_ticks"] * seconds_per_tick * SAMPLE_RATE)
            if len(rendered):
                pan_into(stem, rendered, start, gain * velocity_gain(note["velocity"]), pan)
                note_count += 1
            sources[sample_meta["asset_id"]] = {
                "asset_id": sample_meta["asset_id"], "relative_path": sample_meta["relative_path"],
                "sha256": sample_meta["sha256"], "license": sample_meta["license"],
                "sample_pack": sample_meta["sample_pack"], "attribution": sample_meta["attribution"],
            }

        mix += stem
        stem_path = output_dir / f"{midi_path.stem}_track_{track['index']:02d}_{role}.wav"
        write_wav(stem_path, stem)
        track_reports.append({
            "midi_track_index": track["index"], "program": program, "role": role,
            "sample_assignment": label, "notes_rendered": note_count, "stem": stem_path.name,
        })

    peak = float(np.max(np.abs(mix))) if mix.size else 0.0
    target_peak = 10 ** (-1.5 / 20.0)
    if peak > 0:
        mix *= target_peak / peak
    mix_path = output_dir / f"{midi_path.stem}_48k24.wav"
    write_wav(mix_path, mix)
    report = {
        "midi": str(midi_path), "mix": mix_path.name, "sample_rate_hz": SAMPLE_RATE,
        "bpm": round(60_000_000 / tempo, 3), "duration_seconds": round(end_time, 3),
        "peak_before_normalization": peak, "target_sample_peak_dbfs": -1.5,
        "sample_assignment_notes": "Bowed Psaltery is a VCSL CC0 zither timbre; MIDI program labels are kept as source intent.",
        "tracks": track_reports, "sample_sources": list(sources.values()),
    }
    (output_dir / f"{midi_path.stem}_provenance.json").write_text(json.dumps(report, indent=2))
    db.close()
    return report


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("midi", type=Path)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, default=DEFAULT_CATALOG)
    args = parser.parse_args()
    report = render(args.midi.resolve(), args.out.resolve(), args.catalog.resolve())
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
