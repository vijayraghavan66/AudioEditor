#!/usr/bin/env python3
"""Run the Apache-2.0 SkyTNT MIDI model locally; checkpoints are never put in Git."""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
from pathlib import Path

import numpy as np
import torch
from safetensors.torch import load_file


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-dir", type=Path, default=Path.home()/".local/share/cinescore-music-engine/SkyTNT-midi-model")
    parser.add_argument("--model-dir", type=Path, default=Path.home()/".cache/cinescore-models/skytnt-midi-model")
    parser.add_argument("--out", type=Path, required=True, help="Output .mid file")
    parser.add_argument("--seed", type=int, default=91033)
    parser.add_argument("--events", type=int, default=420, help="Generated event count; 420 produced about 17 seconds here")
    parser.add_argument("--bpm", type=int, default=96)
    parser.add_argument("--device", choices=("auto", "mps", "cpu"), default="auto")
    args = parser.parse_args()

    sys.path.insert(0, str(args.source_dir.resolve()))
    import MIDI
    from midi_model import MIDIModel, MIDIModelConfig

    weight_path = args.model_dir / "model.safetensors"
    config_path = args.model_dir / "config.json"
    if not weight_path.is_file() or not config_path.is_file():
        raise SystemExit(f"Missing SkyTNT model files in {args.model_dir}; run the documented local download first.")

    device = args.device
    if device == "auto":
        device = "mps" if torch.backends.mps.is_available() else "cpu"
    config = MIDIModelConfig.from_json_file(str(config_path))
    model = MIDIModel(config=config)
    state = load_file(str(weight_path), device="cpu")
    missing, unexpected = model.load_state_dict(state, strict=False)
    if missing or unexpected:
        raise RuntimeError(f"Checkpoint mismatch: missing={len(missing)} unexpected={len(unexpected)}")
    del state
    model.to(device=device, dtype=torch.float32).eval()

    tokenizer = model.tokenizer
    events = [["set_tempo", 0, 0, 0, args.bpm]]
    # SkyTNT v1 exposes tempo and GM patch conditioning, but not key/scale or text prompts.
    patches = [(0, 48), (1, 38), (2, 61), (9, 0)]
    for index, (channel, program) in enumerate(patches, start=1):
        events.append(["patch_change", 0, 0, index, channel, program])
    encoded = [tokenizer.event2tokens(event) for event in events]
    encoded = [event for event in encoded if event]
    prompt = np.asarray(
        [[tokenizer.bos_id] + [tokenizer.pad_id] * (tokenizer.max_token_seq - 1)] + encoded,
        dtype=np.int64,
    )

    started = time.perf_counter()
    generator = torch.Generator(device=device).manual_seed(args.seed)
    sequence = model.generate(
        prompt=prompt, batch_size=1, max_len=len(prompt) + args.events,
        temp=0.95, top_p=0.96, top_k=32, generator=generator,
    )[0]
    score = tokenizer.detokenize(sequence)
    midi_bytes = MIDI.score2midi(score)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(midi_bytes)

    note_count = sum(1 for track in score[1:] for event in track if event and event[0] == "note")
    report = {
        "model": "skytnt/midi-model",
        "model_license": "Apache-2.0",
        "checkpoint": str(weight_path),
        "device": device,
        "seed": args.seed,
        "bpm": args.bpm,
        "tokenizer_version": tokenizer.version,
        "events_requested": args.events,
        "note_count": note_count,
        "inference_seconds": round(time.perf_counter() - started, 3),
        "midi": str(args.out.resolve()),
        "conditioning_limit": "This checkpoint conditions on tempo and GM patches; it does not accept a text prompt or key/scale in v1.",
    }
    args.out.with_suffix(".json").write_text(json.dumps(report, indent=2))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
