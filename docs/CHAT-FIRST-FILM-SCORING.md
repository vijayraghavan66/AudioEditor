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

The separate symbolic Z.ai/ZCode composition adapter is text-only. For film scoring, its calls are also gated by the external-processing choice. A deterministic CPU composition path is available without provider credentials. Provider output is validated as symbolic notes, then remains a reviewable proposal.

The current audio analyzer reports silence and level measurements. It does not identify words, separate dialogue from music/effects, remove an existing soundtrack, or duck music against dialogue automatically. The original video file is preserved. Preview audio is a bounded built-in synth rendering of editable notes; it is not a Muser render, does not load the private sample library, and is not a final mastered mix. Use Studio's local project renderer and sample browser for production playback/export. Existing project export can mux a rendered score while preserving the source video; see [README](../README.md#scored-movie-cli).

## Synthetic acceptance

This suite creates a tiny red-to-blue video with an audible tone locally; a deterministic test-only vision endpoint returns explicitly labeled fixture observations. It exercises upload, scene cut detection, grounded cue generation, cue correction, editable MIDI, WAV preview, apply, a targeted revision, and text-only composition. It performs no real model inference:

```sh
CINESCORE_QA_VISION_FIXTURE=1 CINESCORE_QA_SAMPLE_FIXTURE=1 node scripts/qa.mjs tests/chat-film.spec.mjs
npm run test:unit
```

The QA runner uses a temporary isolated runtime and removes its fixture server when finished. The synthetic observation is not evidence of real visual understanding.

## Mac acceptance with real media

1. Set a persistent media workspace and the paths to locally installed FFmpeg/FFprobe. Start CineScore and confirm it is reachable at `http://127.0.0.1:4317`.
2. Use a short authorized scene copy first. Upload it in Chat, leave external processing off for local-only behavior, and verify progress, source-video playback, detected scene times, extracted-audio measurements, and the explicit no-vision status.
3. To test genuine visual understanding, configure a **local** vision endpoint or explicitly authorize external processing for a configured remote endpoint. Run the same scene and check that each observation shows its timestamp and can be corrected in the cue editor. Do not treat a deterministic fixture as this acceptance.
4. Add the local sample-library path, index it, confirm recommendations reference assets in that library, then audition the mapped asset from Studio. Verify the private library stays outside the repository.
5. Compare original-video audio, BGM-only and combined modes; inspect a revision in the change inspector; open the exact proposal in Studio; export WAV/MIDI and a scored copy of the video; check sync at the start, one cue point and the end.
6. Restart CineScore during a queued/running task only when practical, then verify task state recovery and that no unreviewed revision was silently applied.

For a real browser run, install the Playwright-managed browser where permitted (`npx playwright install chromium`) or point `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` / `CHROME_PATH` at a compatible browser. The runner also accepts `CINESCORE_BROWSER_CHANNEL`. `playwright.config.mjs` discovers configured and standard browser paths. This cloud runtime has no browser binary, so the UI was not visually exercised here.

## Known workflow boundaries

- Scene detection is FFmpeg's visual-change heuristic; gradual transitions and flashes may be missed or misclassified.
- Frame sampling is bounded (at most 24 sent to a vision provider). It is not exhaustive playback analysis.
- The cue sheet is editable, but semantic accuracy depends on a configured real vision model and user correction.
- Current targeted revision support includes preserving the existing melody while changing bass/percussion, and adding a cue edit. It does not yet provide arbitrary natural-language control of every DSP, automation or arrangement parameter.
- Muser is integrated as a local structured project/import/render adapter, but the chat film pipeline does not yet invoke a configured Muser CLI. No external composition engine or model was available in this cloud acceptance.
- MP3, stems and scored-video export remain available from the existing Studio export flow. Chat currently attaches the generated WAV and MIDI preview exports.
