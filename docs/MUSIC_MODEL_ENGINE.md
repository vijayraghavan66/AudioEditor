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

## Six-concept comparison project

The active CineScore workspace is a **new** project, `Villain Reveal — Six Concept Comparison` (project ID `ab73a4ed77aceb86c6d3540d265c2346`, revision 12). The earlier `Villain Reveal — C Rev2 + Local AI Comparisons` project (ID `7868c2df03a1c1484f0edf1532ead7f1`) remains in the project list and was not overwritten. All six sample-enhanced 15-second mixes are aligned at the start of the timeline; Concept 01 is unmuted and the other five are muted. Use the existing track Mute/Solo controls to audition one alternative at a time. No 90-second cue was expanded.

All six ACE jobs ran serially through the already-loaded `acestep-v15-turbo` + `acestep-5Hz-lm-0.6B` service. They used 8 Turbo steps, seed 93001–93006, requested 96 BPM / D Phrygian / 4/4. Generation times were 116.67, 58.34, 73.77, 77.42, 50.99 and 78.08 seconds respectively. The raw MP3 and 48 kHz / 24-bit WAV, prompt, settings, seed and generation report are stored locally under `projects/villain-original/model-demos/six_concepts/`.

| # | Concept | Seed | Generation | ACE-Step audio-understanding estimate | librosa heuristic |
|---|---|---:|---:|---|---|
| 01 | Distorted bass / syncopated percussion | 93001 | 116.67 s | 104 BPM, F major, “schlager” | 129.2 BPM, F♯ minor |
| 02 | Dark electronic club | 93002 | 58.34 s | 100 BPM, F major, EDM/electro-pop | 129.2 BPM, F♯ minor |
| 03 | Tamil-cinema-inspired percussion / brass | 93003 | 73.77 s | 90 BPM, C major, Eurodance | 184.57 BPM, A major |
| 04 | Minimal intimidating bass | 93004 | 77.42 s | 40 BPM, D minor, synth-funk | 95.7 BPM, F♯ minor |
| 05 | Industrial percussion / synth textures | 93005 | 50.99 s | 90 BPM, C major, techno | 95.7 BPM, D minor |
| 06 | Orchestral-electronic elevation | 93006 | 78.08 s | 40 BPM, G major, fanfare | 129.2 BPM, D major |

The six raw ACE concepts and six sample-enhanced versions are all retained. Sample patterns were aligned to the requested 96 BPM. The beat estimates above disagree with that setting for several concepts, so treat the overlays as audition candidates; if they feel late/early, the first mix pass needs timing alignment to the chosen audio rather than extending any cue.

Each final comparison track adds a locally rendered CC0 sample layer: kick/snare/hat for syncopation; a retimed bass loop and hats for club; darbuka/timpani/brass stabs for the Tamil-cinema-inspired option; sparse bass/kick/timpani for minimal; metal impacts/fuzz texture for industrial; and bowed psaltery/strings/brass/timpani/impact for orchestral-electronic. The Tamil-inspired layer uses recorded world percussion; the library search did not find an authentic thavil/parai/urumi sample. Every layer has a separate aligned stem and a provenance record with catalog ID, hash, license, transposition, gain and pan. The raw ACE audio remains untouched. The final mixes target −1.5 dBFS sample peak; sample layers are scaled to −8 dB RMS relative to the corresponding ACE render.

The machine's ACE-Step `full_analysis_only` pass and a separate `librosa` beat/chroma heuristic did **not** consistently confirm the requested musical metadata. ACE-Step labels ranged from 40–104 BPM and F major, C major, D minor or G major; its captions described a number of renders as electronic loops, Eurodance or fanfare. Librosa estimates were 95.7–184.6 BPM and gave different heuristic keys. These are diagnostics rather than ground truth, but they flag that the model may not have followed the brief tightly. Please audition the six project lanes before choosing a direction; no artist-level or subjective quality claim is made.

### ACE-Step editing and track-separation check

The runtime model inventory reports Turbo support for `text2music`, `repaint`, `cover` and `cover-nofsq`; it does not list `extract`, `lego` or `complete`. I tested `repaint` on Concept 01 from 5.0–8.0 seconds with a 0.4-second crossfade. It returned two variants because the service default batch size was 2; both are preserved under `six_concepts/feature_tests/`. Outside the edited window, variant 1 correlations were 0.9999 before and after; variant 2 was 0.9998 before and 0.9993 after (MP3/WAV round-trip differences). The edited region had substantially lower correlation. Turbo's inventory does not expose track separation or multi-track `lego`, so those modes were not run on another DiT checkpoint. The current working M5 configuration completed text generation, analysis and repaint without MPS OOM; the prior 1.7B generation OOM remains a reason to stay with 0.6B.

## MIDI-GPT and other candidates

| Candidate | License and weights | Apple Silicon assessment |
|---|---|---|
| MIDI-GPT | Code is MIT; gated pretrained weights are CC BY-NC 4.0. Checkpoints are 82.5 MB (`yellow_small`), 351 MB (`yellow_medium`), 358 MB (`prism_medium`) and 359 MB (`expressive_medium`). The local download returned HTTP 401 because this machine has not accepted/authenticated the gated license. | Best match for editable multitrack generation and infilling. I installed its client library, but did not access weights or generate from them. It is not cleared for commercial cues without separate rights. |
| SkyTNT `midi-model` | Apache-2.0 code and weights; 933 MB SafeTensors or 821 MB ONNX; 0.2B parameters. | MPS inference succeeded on this M5. The v1 checkpoint generates without text prompts and only takes BPM/program setup, so the output is a symbolic-model baseline rather than a controllable villain cue. |
| Microsoft MuseCoco | Muzic code is MIT. Hugging Face cards list Apache-2.0 weights. Text-to-attribute weights are 1.35 GB (the full repository is about 4.03 GB including optimizer state); attribute-to-music weights are 14.5 GB. | Its 14.5 GB symbolic-generation checkpoint is too large for this 16 GB unified-memory Mac once runtime overhead is included. It also needs a structured attribute stage. Not downloaded or run. |
| Microsoft Museformer | Muzic code is MIT; the README links a checkpoint download without publishing a clear size or checkpoint license. | The official setup recommends an NVIDIA V100 32 GB and CUDA 11.3, Python 3.8, and Triton. Poor fit for native MPS/MLX. Not downloaded or run. |
| Demucs | Repository code is MIT. Its maintainer says the pretrained weights are not covered by MIT and are only for scientific purposes; the archived repository has an 80 MB model already cached locally. | Not used for project stems or shipped in the workflow. The weights are not cleared for commercial production use. |

For transcription and structure analysis, Spotify Basic Pitch is Apache-2.0 and produces note/pitch-bend MIDI, but its README recommends Python 3.10 for M1 Macs and says it works best on a single instrument source; it was not installed or run here. MuScriptor-small is a multi-instrument 412 MB/MPS option, but its gated weights and outputs are CC BY-NC 4.0. I did not download it. In this run I used ACE-Step's built-in full-audio analysis with the same local 0.6B model, plus librosa 0.11.0 (ISC, no weights) for tempo/onset/chroma heuristics. The ACE captions and key/BPM estimates disagreed often enough that they should not drive final approval.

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
scripts/music_engine/ace_step_client.py repaint \
  --source projects/villain-original/model-demos/six_concepts/01_01_distorted_syncopation.wav \
  --start 5 --end 8 --crossfade .4 \
  --prompt "Replace this segment with a tight tom fill; preserve the motif outside it" \
  --out projects/villain-original/model-demos/six_concepts/feature_tests/repaint.wav
```

Start the local server with `scripts/music_engine/start_ace_step.sh`. The script binds to loopback, defaults to the Turbo DiT and the M5-safe 0.6B LM, and keeps checkpoints outside Git. For the six-concept workflow, run these serially:

```bash
python3 scripts/music_engine/generate_six_concepts.py
"$HOME/.local/share/cinescore-music-engine/ACE-Step-1.5/.venv/bin/python" \
  scripts/music_engine/render_six_sample_layers.py
python3 scripts/music_engine/create_six_concept_project.py --port 4318
```

The project-creation command refuses to reuse an existing project name; choose a different `--name` for a later comparison round. To inspect structure without another model, run `analyze_ace_audio.py` and `analyze_concept_audio.py` on the raw WAVs. For editable MIDI:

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
- [ACE-Step task-type definitions](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/acestep/constants.py), [ACE-Step audio-analysis API path](https://github.com/ACE-Music/ACE-Step-1.5/blob/main/acestep/api/job_analysis_runtime.py)
- [Spotify Basic Pitch repository and CoreML notes](https://github.com/spotify/basic-pitch), [Apache-2.0 license](https://github.com/spotify/basic-pitch/blob/main/LICENSE)
- [MuScriptor repository](https://github.com/muscriptor/muscriptor), [gated small checkpoint and CC BY-NC weights](https://huggingface.co/MuScriptor/muscriptor-small)
- [librosa beat tracker](https://librosa.org/doc/latest/auto_tutorials/01-intro/06-rhythm.html), [ISC license](https://github.com/librosa/librosa/blob/main/LICENSE.md)
