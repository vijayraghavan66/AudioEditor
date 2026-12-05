# Local music-model research and workflow

## What was run on this M5

Machine: Apple M5, 16 GB unified memory, macOS arm64. Python 3.12 and the model runtime live under `~/.local/share/cinescore-music-engine`; weights live under `~/.cache/cinescore-models`. Neither is in this repository. Inference ran locally; no paid API was used.

| Model | Local result | Practical use |
|---|---|---|
| ACE-Step 1.5 Turbo + 0.6B LM | Generated two 15-second instrumental demos at 96 BPM, D Phrygian, 4/4. The reported generation times were 119.18 s (seed 91024; LM 3.15 s, DiT 116.03 s) and 188.58 s (seed 91025; LM 7.03 s, DiT 181.55 s). MPS used native MLX paths. The M5 detector exposed 11.84 GB to MPS and selected the 0.6B tier. | Prompted audio BGM, but audio is not editable as MIDI. ACE-Step 1.5 lists track separation and multi-track generation; those base-model modes were researched but not benchmarked in this run. |
| ACE-Step 1.5 + 1.7B LM | Weights loaded after a diagnostic tier override, but generation failed with an MPS out-of-memory error. I stopped the run and kept the platform safeguards enabled. | Do not select 1.7B on this M5 for generation. |
| SkyTNT `midi-model` | Two 240-event outputs took 15.36–17.69 s. A 420-event output took 19.44 s in the first run and 23.27 s through the reusable CLI. It produced 420 notes over four active lanes (strings, synth bass, brass, drums), 96 BPM, 16.85 s. | Fast, editable MIDI conditioned on tempo and General MIDI programs. This v1 checkpoint does not accept text, key, or scale conditioning. |

The two ACE-Step WAV conversions are 48 kHz / 24-bit. Demo 01 measures −18.3 dBFS mean and −1.4 dBFS peak; Demo 02 measures −20.2 dBFS mean and −1.5 dBFS peak. These signal measurements do not establish subjective quality. The MIDI-generated sample render is 17.675 s / 48 kHz / 24-bit, with a −16.1 dBFS mean and −1.5 dBFS peak.

The earlier Codex-built Variation C rev2 is 90 s and has verified digital silence from 35–40 s. Its mix measures −18 dBFS mean and −1.66 dBFS peak; its revised kit and darbuka peaks are −4.3 and −3.8 dBFS. The added model previews are separate, muted timeline choices. Listen and compare them in CineScore before choosing a final cue. This session cannot receive audio input, so I have not certified the mixes by subjective listening.

## MIDI-GPT and other candidates

| Candidate | License and weights | Apple Silicon assessment |
|---|---|---|
| MIDI-GPT | Code is MIT; gated pretrained weights are CC BY-NC 4.0. Checkpoints are 82.5 MB (`yellow_small`), 351 MB (`yellow_medium`), 358 MB (`prism_medium`) and 359 MB (`expressive_medium`). The local download returned HTTP 401 because this machine has not accepted/authenticated the gated license. | Best match for editable multitrack generation and infilling. I installed its client library, but did not access weights or generate from them. It is not cleared for commercial cues without separate rights. |
| SkyTNT `midi-model` | Apache-2.0 code and weights; 933 MB SafeTensors or 821 MB ONNX; 0.2B parameters. | MPS inference succeeded on this M5. The v1 checkpoint generates without text prompts and only takes BPM/program setup, so the output is a symbolic-model baseline rather than a controllable villain cue. |
| Microsoft MuseCoco | Muzic code is MIT. Hugging Face cards list Apache-2.0 weights. Text-to-attribute weights are 1.35 GB (the full repository is about 4.03 GB including optimizer state); attribute-to-music weights are 14.5 GB. | Its 14.5 GB symbolic-generation checkpoint is too large for this 16 GB unified-memory Mac once runtime overhead is included. It also needs a structured attribute stage. Not downloaded or run. |
| Microsoft Museformer | Muzic code is MIT; the README links a checkpoint download without publishing a clear size or checkpoint license. | The official setup recommends an NVIDIA V100 32 GB and CUDA 11.3, Python 3.8, and Triton. Poor fit for native MPS/MLX. Not downloaded or run. |
| Demucs | Repository code is MIT. Its maintainer says the pretrained weights are not covered by MIT and are only for scientific purposes; the archived repository has an 80 MB model already cached locally. | Not used for project stems or shipped in the workflow. The weights are not cleared for commercial production use. |

ACE-Step 1.5 upstream lists MIT for code and model weights and documents macOS Apple Silicon scripts using MLX. I used that upstream local API rather than the community DJ wrapper, so generation did not call a hosted conversational provider. The separate `ace-step-apple-silicon` fork says 16 GB is its minimum and 32 GB recommended; the upstream tier detector's 11.84 GB MPS limit is what determined the 0.6B setting here.

## Sample-based MIDI rendering

`render_midi_with_catalog_samples.py` reads stable asset IDs and SHA-256 values from `samples/catalog.sqlite`, decodes the source files locally, and writes aligned audio stems plus a 48 kHz / 24-bit audition mix. The current SkyTNT render uses the local VCSL bowed-psaltery multisamples and CC0 drum hits, AudioTools CC0 bass/brass samples, and records source IDs, paths, hashes and license names in its provenance JSON. It does not copy raw samples into Git.

The rendered MIDI and its editable four-lane note arrangement are in the CineScore project. The audio stems and reference mix are muted; the separate C Rev2 mix is active. Toggle the mute controls to compare the renders without summing them together.

## Local CLI workflow

With the local ACE-Step server running:

```bash
scripts/music_engine/ace_step_client.py health
scripts/music_engine/ace_step_client.py generate \
  --prompt "Original instrumental cinematic villain reveal, punchy drums, deep bass, short brass stabs; no choir or sustained chord pad" \
  --duration 15 --bpm 96 --key "D Phrygian" --seed 91024 \
  --out projects/villain-original/model-demos/ace_step/new_demo.wav
```

Start the local server with `scripts/music_engine/start_ace_step.sh`. The script binds to loopback, defaults to the Turbo DiT and the M5-safe 0.6B LM, and keeps checkpoints outside Git. For editable MIDI:

```bash
"$HOME/.local/share/cinescore-music-engine/ACE-Step-1.5/.venv/bin/python" \
  scripts/music_engine/run_skytnt_midi.py --seed 91033 --events 420 \
  --out projects/villain-original/model-demos/skytnt/new_cue.mid
"$HOME/.local/share/cinescore-music-engine/ACE-Step-1.5/.venv/bin/python" \
  scripts/music_engine/render_midi_with_catalog_samples.py \
  projects/villain-original/model-demos/skytnt/new_cue.mid \
  --out projects/villain-original/model-demos/skytnt/rendered
"$HOME/.local/share/cinescore-music-engine/ACE-Step-1.5/.venv/bin/python" \
  scripts/music_engine/import_midi_render_to_studio.py \
  projects/villain-original/model-demos/skytnt/new_cue.mid \
  projects/villain-original/model-demos/skytnt/rendered/new_cue_48k24.wav \
  --stems projects/villain-original/model-demos/skytnt/rendered
```

The current machine already has both source checkouts and weights in the locations used by the CLI. On a fresh machine, create them outside the workspace and Git:

```bash
WORKSPACE_ROOT="$(pwd)"
mkdir -p "$HOME/.local/share/cinescore-music-engine" "$HOME/.cache/cinescore-models/skytnt-midi-model"
git clone --depth 1 https://github.com/ACE-Music/ACE-Step-1.5.git \
  "$HOME/.local/share/cinescore-music-engine/ACE-Step-1.5"
cd "$HOME/.local/share/cinescore-music-engine/ACE-Step-1.5"
uv python install 3.12
uv sync
uv pip install --python .venv/bin/python -r "$WORKSPACE_ROOT/scripts/music_engine/requirements.txt"
git clone --depth 1 https://github.com/SkyTNT/midi-model.git \
  "$HOME/.local/share/cinescore-music-engine/SkyTNT-midi-model"
.venv/bin/python - <<'PY'
from huggingface_hub import snapshot_download
from pathlib import Path
snapshot_download(
    "skytnt/midi-model",
    allow_patterns=["config.json", "model.safetensors"],
    local_dir=str(Path.home()/".cache/cinescore-models/skytnt-midi-model"),
)
PY
```

Run `scripts/music_engine/start_ace_step.sh` from the workspace, then use the ACE-Step client commands above. Install `ffmpeg` for MIDI sample rendering and for converting ACE-Step MP3 output to WAV. The SkyTNT source checkout and all weights stay under user-local directories.

## Sources

- [ACE-Step 1.5 upstream repository and Mac/MLX support](https://github.com/ACE-Music/ACE-Step-1.5), [official model files and sizes](https://huggingface.co/ACE-Music/Ace-Step1.5/tree/main), [official 0.6B LM files](https://huggingface.co/ACE-Music/acestep-5Hz-lm-0.6B/tree/main)
- [Apple Silicon ACE-Step fork requirements and memory tiers](https://github.com/clockworksquirrel/ace-step-apple-silicon)
- [MIDI-GPT code and separate weight license](https://github.com/Metacreation-Lab/MIDI-GPT), [checkpoint weights and sizes](https://huggingface.co/Metacreation/MIDI-GPT/tree/main)
- [SkyTNT model card, Apache-2.0 license and parameter count](https://huggingface.co/skytnt/midi-model), [SkyTNT code](https://github.com/SkyTNT/midi-model)
- [Microsoft Muzic license](https://github.com/microsoft/muzic/blob/main/LICENSE), [MuseCoco generation instructions](https://github.com/microsoft/muzic/blob/main/musecoco/README.md), [MuseCoco text model files](https://huggingface.co/XinXuNLPer/MuseCoco_text2attribute/tree/main), [MuseCoco MIDI model files](https://huggingface.co/XinXuNLPer/MuseCoco_attribute2music/tree/main), [Museformer hardware requirements](https://github.com/microsoft/muzic/blob/main/museformer/README.md)
- [Demucs repository](https://github.com/facebookresearch/demucs), [maintainer statement on pretrained-weight use](https://github.com/facebookresearch/demucs/issues/327)
