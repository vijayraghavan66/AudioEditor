#!/usr/bin/env python3
"""Generate six serial ACE-Step villain-reveal sketches on the local API."""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from pathlib import Path


CONCEPTS = [
    {
        "id": "01_distorted_syncopation",
        "title": "Distorted bass / syncopated percussion",
        "prompt": (
            "Original instrumental villain reveal, heavy distorted mono bass leads a tight 3+3+2 kick-and-tom "
            "pattern, clipped snare and metallic hats. A memorable two-note D–Eb bass hook answers the drums, "
            "then shifts one accent late in the phrase. Dry and forceful; no risers, choir or sustained chord bed."
        ),
    },
    {
        "id": "02_dark_club",
        "title": "Dark electronic club",
        "prompt": (
            "Original dark club-inspired cinematic villain cue, four-on-the-floor kick, sharply pulsing sub, "
            "offbeat bass stabs and short sixteenth-note hat bursts. A three-note D–Ab–Eb synth hook changes "
            "its last note on the second pass. Sleek and menacing, no festival drop, vocals, choir or long pads."
        ),
    },
    {
        "id": "03_tamil_percussion_brass",
        "title": "Tamil cinematic percussion / brass",
        "prompt": (
            "Original aggressive Tamil-cinema villain reveal, thavil-inspired rolling strokes and parai-inspired "
            "open hits in a distinctive 2+3+3 accent cycle. Short low-brass stabs answer a rising D–Eb–A hook; "
            "a drum break leaves space before the brass response. Raw, punchy and rhythm-led; no choir or long chords."
        ),
    },
    {
        "id": "04_minimal_bass",
        "title": "Minimal intimidating bass",
        "prompt": (
            "Original minimalist villain cue. Deep sub bass plays a two-note D–Eb motif with deliberate gaps; "
            "each return changes rhythm slightly. Sparse kick on beat one and a dry tom response create weight "
            "without filling every bar. Intimate and threatening; no pads, choir, risers or busy melody."
        ),
    },
    {
        "id": "05_industrial_texture",
        "title": "Industrial percussion / synth textures",
        "prompt": (
            "Original experimental industrial villain cue. A displaced metallic-clank pattern, distorted low "
            "impacts and tight gated synth pulses create the groove. The hook is four hits—low, high, rest, low—"
            "with one changed ending on pass two. Controlled and rhythmic, not a noise wash; no trailer risers, "
            "choir or sustained chord clusters."
        ),
    },
    {
        "id": "06_orchestral_electronic_elevation",
        "title": "Orchestral-electronic villain elevation",
        "prompt": (
            "Original orchestral-electronic villain elevation. A short repeating low-string ostinato anchors "
            "punchy brass-and-synth unison stabs; frame-drum and timpani hits answer in a firm two-bar rhythm. "
            "Develop one three-note hook by changing register and adding counter-rhythm, ending on a sharp hit, "
            "not a long chord. No choir or generic trailer swell."
        ),
    },
]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("projects/villain-original/model-demos/six_concepts"))
    parser.add_argument("--base-url", default=os.getenv("CINESCORE_ACESTEP_BASE_URL", "http://127.0.0.1:8017"))
    parser.add_argument("--start-index", type=int, default=1, choices=range(1, 7))
    args = parser.parse_args()

    args.out.mkdir(parents=True, exist_ok=True)
    client = Path(__file__).with_name("ace_step_client.py")
    manifest_path = args.out / "six_concepts_manifest.json"
    if manifest_path.exists() and args.start_index > 1:
        manifest = json.loads(manifest_path.read_text())
    else:
        manifest = {
            "model": "ACE-Step 1.5 Turbo + acestep-5Hz-lm-0.6B",
            "generation": {"duration_seconds": 15, "bpm": 96, "key": "D Phrygian", "time_signature": "4/4", "steps": 8},
            "serial_inference": True,
            "concepts": [],
        }
    for index, concept in enumerate(CONCEPTS[args.start_index - 1:], start=args.start_index):
        seed = 93000 + index
        out_path = args.out / f"{index:02d}_{concept['id']}.wav"
        print(f"START {index}/6 · {concept['title']} · seed {seed}", flush=True)
        subprocess.run([
            sys.executable, str(client), "--base-url", args.base_url, "generate",
            "--prompt", concept["prompt"], "--duration", "15", "--bpm", "96",
            "--key", "D Phrygian", "--seed", str(seed), "--steps", "8", "--out", str(out_path),
        ], check=True)
        sidecar = json.loads(out_path.with_suffix(out_path.suffix + ".json").read_text())
        entry = {**concept, "seed": seed, "audio": out_path.name, "metadata": sidecar}
        manifest["concepts"] = [x for x in manifest["concepts"] if x.get("id") != concept["id"]]
        manifest["concepts"].append(entry)
        manifest_path.write_text(json.dumps(manifest, indent=2))
        print(f"DONE {index}/6 · {sidecar.get('generation_info')}", flush=True)


if __name__ == "__main__":
    main()
