# Local video analysis pipeline

`analyzeVideo()` in `scripts/intelligence/video-analysis.mjs` provides bounded local media inspection for durable film-scoring tasks. It does not send media to a provider, infer visual meaning, modify the source, or generate music. A separate vision/audio service must interpret the extracted assets; when that service is not configured, the result explicitly says that semantic analysis has not occurred.

## Runtime requirements

- Node.js 24 or newer.
- `ffprobe` and `ffmpeg` on `PATH`, or set `FFPROBE_PATH` / `FFMPEG_PATH`.
- `CINESCORE_MEDIA_WORKSPACE` may point to a persistent writable directory outside the Git checkout. If omitted, output goes to `<system temp>/cinescore-media`.

The input file is treated as read-only. Each job creates a new directory named with its validated job ID; callers should use unique IDs and clean up expired job directories through their task-retention policy. The pipeline does not delete partial results when cancelled so recovery/cleanup remains under the durable task owner.

## API

```js
import { analyzeVideo } from './scripts/intelligence/video-analysis.mjs';

const controller = new AbortController();
const result = await analyzeVideo({
  inputPath: '/path/to/scene.mov',
  workspace: process.env.CINESCORE_MEDIA_WORKSPACE,
  jobId: 'film-task-123',
  signal: controller.signal,
  onProgress: async event => persistTaskProgress(event),
});
```

Progress callbacks are awaited and receive `{stage,state,completed,total,...}` events for probe, scene detection, representative frame extraction, and audio extraction. Aborting terminates active FFmpeg/FFprobe children, attempts a forced kill after a short grace period, and rejects with the abort reason. Every process uses argument arrays without a shell and has a timeout. Input size, duration, frame count, image dimensions, log capture, and process duration are bounded by options.

The stable result shape is:

```js
{
  sourcePath, jobId, jobDirectory, limitations,
  metadata: {
    durationSeconds, frameRate, width, height,
    videoStreams: [{ index, codec, width, height, frameRate, startSeconds, isPrimary }],
    audioStreams: [{ index, codec, sampleRate, channels, language, startSeconds }]
  },
  scenes: [{ index, startSeconds, endSeconds, durationSeconds, boundary }],
  frames: [{ timestampSeconds, path, reason, sizeBytes }],
  extractedAudio: { path, sampleRate, channels, sizeBytes, purpose } | null,
  analysis: { sceneThreshold, minSceneGapSeconds, frameIntervalSeconds, maxFrames, sampledFrameCount }
}
```

Frame timestamps are seconds on the source timeline. Frames are sampled near scene boundaries, at scene midpoints, and at a bounded uniform interval; they are not an exhaustive frame dump. Audio is extracted from the first audio stream as mono 16 kHz PCM WAV solely as input for later local audio analysis. A missing audio stream returns `extractedAudio: null` and a limitation entry. Downmixing does not separate dialogue, music, or sound effects.

Scene boundaries are detected with FFmpeg's visual-change score filter. The score threshold is configurable; this heuristic can miss gradual cuts, identify flashes, or split a camera transition. PySceneDetect is not required. The returned scene descriptions are only time ranges; no character, action, mood, dialogue, or narrative interpretation is implied. The limitation list records this explicitly, including when FFmpeg scene detection fails.

## Bounds and configuration

`analyzeVideo` accepts optional `maxInputBytes` (default 4 GiB), `maxDurationSeconds` (1 hour), `maxFrames` (48; hard maximum 256), `frameIntervalSeconds` (10), `maxDimension` (1024; hard maximum 4096), `sceneThreshold` (0.32), `minSceneGapSeconds` (0.75), and `processTimeoutMs` (120 seconds). `workspace` must resolve outside the application repository. Choose tighter limits for interactive uploads and enforce any additional account/storage quotas in the server task layer.

The function uses a per-task output directory, but callers should create unique task IDs, enforce upload authorization before calling it, and persist task state/results outside the source repository. Do not expose local frame/audio paths directly to a remote model: provider transfer should be an explicit, separately authorized step.

## Deterministic tests

Run:

```sh
node --test tests/video-analysis.test.mjs
```

When FFmpeg and FFprobe are installed, the integration test constructs a two-second red-to-blue synthetic clip with a sine audio track locally. It checks probe metadata, a cut near one second, bounded timestamped JPEG frames, WAV extraction, and explicit limits on interpretation. It downloads no media or models. Without FFmpeg, only the media integration test is skipped; normalization and timestamp-selection tests still run.
