# Chat-first film scoring

CineScore now opens in **Chat**. Describe a cue, add a video or reference audio, watch the durable task progress, review the timestamped cue sheet, audition revisions, and explicitly apply a proposal to the associated Studio project. **Studio** remains the full editor and opens the same project and revision. Chat and Studio switch in the same page so an active preview is not torn down by navigation.

## Local setup

Use Node.js 24+, install FFmpeg/FFprobe, then start the app:

```sh
npm ci
npm start
```

Uploaded media, extracted frames/audio, generated previews, SQLite task records, and other runtime files stay outside Git. Configure a persistent workspace if desired:

```sh
export CINESCORE_MEDIA_WORKSPACE="$HOME/Library/Application Support/CineScore/media"
export CINESCORE_MAX_VIDEO_SECONDS=600
export FFMPEG_PATH=ffmpeg
export FFPROBE_PATH=ffprobe
```

The server binds to loopback by default. Use `SAMPLE_CATALOGUE_ROOT=/path/to/local/library` before starting and index with `npm run intelligence -- index` to enable private-library sample matching. Paths are configurable and are never baked into the source. This cloud implementation did not access or index the user's private Mac library.

## Vision and provider consent

Without a vision provider, CineScore still probes the video, detects heuristic cut timestamps, measures extracted-audio silence/level, and drafts a score from the user's text and timestamps. It explicitly reports that scene meaning was not understood. A configured local loopback vision server can analyze sampled frames without sending them off-device. For remote Z.ai vision, configure the separate vision endpoint and key described in [VISION-PROVIDER.md](VISION-PROVIDER.md); the user must check the external-processing consent control for that task. Only a bounded set of representative frames is sent. The video itself is not uploaded by this feature.

The separate symbolic Z.ai/ZCode composition adapter is text-only. For film scoring, its calls are also gated by the external-processing choice. A deterministic CPU composition path is available without provider credentials. Locally configured symbolic engines can be selected through `CINESCORE_FILM_COMPOSER`, including independent Muser or BeatFlow bridges; each plan is validated and remains a reviewable proposal. See [pluggable composition engines](COMPOSITION-ENGINES.md#film-scoring-provider-selection).

Reference audio is normalized and analyzed locally for an autocorrelation tempo estimate, low-frequency energy movement, level progression, and broad spectral measures. The report does not claim to identify instruments, groove, melody, musical form, or emotional intent, and the numeric evidence is explicitly passed with a no-reproduction instruction. The original video and reference files are preserved. Film export can create MP3 and synchronized MP4 directly from the task preview; applying the score to Studio also attaches the source picture so the complete project export remains available. For better audio rendering, configure a local renderer module using the contract in [composition engines](COMPOSITION-ENGINES.md#optional-local-production-renderer). Without one, the fallback is a bounded CPU oscillator preview, not a professional mix or a claim of actual local-sample playback. Dialogue and existing soundtrack separation/ducking remain unavailable; combine mode mixes the full source audio with the score.

## Synthetic acceptance

This suite creates a tiny red-to-blue video with an audible tone locally; a deterministic test-only vision endpoint returns explicitly labeled fixture observations. It exercises upload, scene cut detection, grounded cue generation, cue correction, editable MIDI, WAV preview, apply, a targeted revision, and text-only composition. It performs no real model inference:

```sh
CINESCORE_QA_VISION_FIXTURE=1 CINESCORE_QA_SAMPLE_FIXTURE=1 node scripts/qa.mjs tests/chat-film.spec.mjs
npm run test:unit
```

The QA runner uses a temporary isolated runtime and removes its fixture server when finished. The acceptance verifies a two-scene upload, local reference-audio feature extraction, a fixture-engine composition, sample indexing and automatic/selected mapping, a deterministic WAV renderer, a deterministic vision fixture, cue correction, editable MIDI, WAV preview, video attachment in Studio, a targeted revision, MP3 delivery, per-track stems ZIP and synchronized MP4 mux. The synthetic observation is not evidence of real visual understanding or music quality.

## Mac acceptance with real media

Start CineScore with the local vision provider and desired composition adapter configured. Ensure FFmpeg, FFprobe and the local sample catalogue are installed/indexed. Then run the acceptance script on a short, authorized scene; the optional reference file should be a recording you are authorized to use:

```sh
export CINESCORE_ACCEPTANCE_VIDEO="/your/authorized/scene.mp4"
export CINESCORE_ACCEPTANCE_REFERENCE_AUDIO="/your/authorized/reference.wav" # optional
export CINESCORE_FILM_COMPOSER=muser
export CINESCORE_VISION_PROVIDER=local
export CINESCORE_VISION_ENDPOINT=http://127.0.0.1:1234/v1/chat/completions
export CINESCORE_VISION_MODEL="your-installed-vision-model"
node scripts/mac-film-acceptance.mjs
```

For remote vision, set `CINESCORE_ACCEPTANCE_ALLOW_EXTERNAL=1` only after deciding to send sampled frames to that configured endpoint. The script requires non-fixture visual observations and the configured composer to be reported by the task. It exercises real upload, reference analysis, sample selection/mapping, decoded browser playback-clock synchronization, targeted revision comparison and FFmpeg MP3/MP4 exports. It writes output files under a temporary directory outside the repository by default; `CINESCORE_ACCEPTANCE_OUTPUT_DIR` can set a destination. The browser timing check is not evidence of audible output from speakers or subjective quality. Listen to the outputs and inspect cues before accepting the score.

After the run, open its conversation in Chat, apply the reviewed score, and confirm Studio has the source picture and mapped sample zones. Compare original-video audio, BGM-only and combined modes. The current analyzer does not separate dialogue/music/effects; combined mode mixes the full original audio. Restart CineScore during a queued/running task only when practical, then verify task recovery and that no unreviewed revision was silently applied.

For a real browser run, install the Playwright-managed browser where permitted (`npx playwright install chromium`) or point `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` / `CHROME_PATH` at a compatible browser. The exporter also accepts `CINESCORE_BROWSER_CHANNEL` and searches standard Linux and macOS Chrome locations. `playwright.config.mjs` discovers configured and standard browser paths.

## Known workflow boundaries

- Scene detection is FFmpeg's visual-change heuristic; gradual transitions and flashes may be missed or misclassified.
- Frame sampling is bounded (at most 24 sent to a vision provider). It is not exhaustive playback analysis.
- The cue sheet is editable, but semantic accuracy depends on a configured real vision model and user correction.
- Current targeted revision support includes preserving the existing melody while changing bass/percussion, and adding a cue edit. It does not yet provide arbitrary natural-language control of every DSP, automation or arrangement parameter.
- Muser and BeatFlow are not bundled or selected automatically. Their installed binaries/models and licensing remain local configuration; provider quality was not evaluated in cloud tests.
- The cloud renderer test verifies the configurable renderer interface with a deterministic WAV fixture, not audible production quality. Actual Muser/sample-library playback must be confirmed on the Mac.
- Chat includes MP3, stems ZIP and scored-video downloads. The complete project bundle remains in Studio export.
