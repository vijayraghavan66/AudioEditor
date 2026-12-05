#!/usr/bin/env python3
"""Import model MIDI notes and sample-rendered stems into a local CineScore session."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import wave
from pathlib import Path

import mido


ROOT = Path(__file__).resolve().parents[2]


def studio(port: int, *args: str) -> dict:
    env = dict(os.environ, PORT=str(port))
    raw = subprocess.check_output(["node", "scripts/studio.mjs", *args], cwd=ROOT, env=env, text=True)
    return json.loads(raw)


def upload(path: Path, port: int) -> str:
    result = studio(port, "upload", str(path.resolve()))
    return result["id"]


def instrument_assignment(program: int, channel: int) -> tuple[str, str]:
    if channel == 9:
        return "SkyTNT MIDI — drums (VCSL + CLR samples)", "sine"
    if program == 38:
        return "SkyTNT MIDI — synth bass (AudioTools FatBass samples)", "sawtooth"
    if program == 61:
        return "SkyTNT MIDI — brass (AudioTools BrassStab samples)", "square"
    return "SkyTNT MIDI — bowed string motif (VCSL LongBow samples)", "triangle"


def collect_notes(path: Path) -> tuple[int, list[dict]]:
    midi = mido.MidiFile(path)
    tempo = 500_000
    for track in midi.tracks:
        for msg in track:
            if msg.type == "set_tempo":
                tempo = msg.tempo
                break
    seconds_per_tick = tempo / 1_000_000 / midi.ticks_per_beat
    groups: dict[tuple[int, int, int], list[dict]] = {}
    for track_index, track in enumerate(midi.tracks):
        tick = 0
        programs: dict[int, int] = {}
        open_notes: dict[tuple[int, int], list[tuple[int, int]]] = {}
        for msg in track:
            tick += msg.time
            if msg.type == "program_change":
                programs[msg.channel] = msg.program
            elif msg.type == "note_on" and msg.velocity > 0:
                open_notes.setdefault((msg.channel, msg.note), []).append((tick, msg.velocity))
            elif msg.type in ("note_off", "note_on"):
                key = (msg.channel, msg.note)
                pending = open_notes.get(key, [])
                if pending:
                    started, velocity = pending.pop(0)
                    if tick > started:
                        channel = msg.channel
                        program = programs.get(channel, 0)
                        group = groups.setdefault((track_index, channel, program), [])
                        group.append({
                            "pitch": int(msg.note),
                            "start": started * seconds_per_tick,
                            "duration": max(0.001, (tick - started) * seconds_per_tick),
                            "velocity": velocity / 127.0,
                        })
    for (track_index, channel, program), notes in groups.items():
        name, instrument = instrument_assignment(program, channel)
        for note in notes:
            note.update({"source_track": track_index, "channel": channel, "program": program,
                         "name": name, "instrument": instrument})
    return int(tempo), list(groups.values())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("midi", type=Path)
    parser.add_argument("audio", type=Path, help="Full sample-rendered mix")
    parser.add_argument("--stems", type=Path, required=True, help="Folder containing the rendered per-instrument stems")
    parser.add_argument("--port", type=int, default=4318)
    args = parser.parse_args()

    midi_path, audio_path = args.midi.resolve(), args.audio.resolve()
    stems = sorted(args.stems.resolve().glob("*_track_*.wav"))
    tempo, groups = collect_notes(midi_path)
    if not groups:
        raise SystemExit("No MIDI notes were found in the generated file.")

    # Upload rendered audio and stems into the local project's media pool first.
    audio_assets = [("SkyTNT Sample Render — full audition mix", audio_path, upload(audio_path, args.port))]
    for stem in stems:
        label = stem.stem.replace("SkyTNT_villain_long_seed_91033_track_", "SkyTNT sample stem ")
        audio_assets.append((label, stem, upload(stem, args.port)))

    project = studio(args.port, "get")
    revision = project["revision"]
    operations: list[dict] = []
    new_tracks: list[str] = []
    run_id = "".join(ch for ch in midi_path.stem if ch.isalnum() or ch in "-_-")[-48:]

    for index, (name, path, asset_id) in enumerate(audio_assets):
        track_id = f"skytnt-{run_id}-audio-{index:02d}"
        new_tracks.append(track_id)
        with wave.open(str(path), "rb") as wav:
            duration = wav.getnframes() / wav.getframerate()
        operations.extend([
            {"op": "add_track", "id": track_id, "name": name, "kind": "audio"},
            {"op": "place_audio", "track": track_id, "asset": asset_id, "start": 0,
             "duration": duration},
            {"op": "mix_track", "track": track_id, "mute": True},
        ])

    for group_index, notes in enumerate(groups):
        first = notes[0]
        name = first["name"]
        instrument = first["instrument"]
        track_id = f"skytnt-{run_id}-midi-{group_index:02d}"
        new_tracks.append(track_id)
        operations.append({"op": "add_track", "id": track_id, "name": name, "kind": "midi", "instrument": instrument})
        operations.append({"op": "mix_track", "track": track_id, "mute": True})
        for note in notes:
            operations.append({
                "op": "add_note", "track": track_id, "pitch": note["pitch"],
                "start": note["start"], "duration": note["duration"], "velocity": note["velocity"],
            })

    if len(operations) > 512:
        raise SystemExit(f"Import needs {len(operations)} operations; split the MIDI file into smaller batches.")
    for index, track_id in enumerate(new_tracks, start=3):
        operations.append({"op": "move_track", "track": track_id, "index": index})
    batch = {"revision": revision, "label": "Import SkyTNT MIDI and sample renders", "operations": operations}
    if len(operations) > 512:
        raise SystemExit(f"Track ordering exceeds the atomic edit limit ({len(operations)} operations).")
    temp_batch = Path("/tmp/cinescore_skytnet_import.json")
    temp_batch.write_text(json.dumps(batch))
    result = studio(args.port, "apply", str(temp_batch))
    print(json.dumps({
        "revision": result["revision"], "tempo_us_per_beat": tempo,
        "midi_tracks": len(groups), "midi_notes": sum(len(group) for group in groups),
        "audio_tracks": len(audio_assets), "operations": len(operations),
        "new_track_ids": new_tracks,
    }, indent=2))


if __name__ == "__main__":
    main()
