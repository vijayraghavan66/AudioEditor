# Architecture

CineScore Studio is a local-first scoring and arrangement editor. Node.js 24+ serves static ES modules and an API from one loopback origin. There is no frontend bundler or hosted service.

- `public/app.js` owns the timeline and connects editing panels. `public/engine.js` schedules synchronized sources against the Web Audio clock, applies mixer routing and DSP, and renders offline. `public/render-project.js` feeds the same renderer from the editor and CLI.
- `server.mjs` maintains SQLite state under `.runtime/`, including project revisions, activity and saved copies. A project edit requires the expected revision; a successful write is broadcast over server-sent events. Media lives outside the Git tree's tracked files and is addressed by SHA-256. Writes require the local session bearer token. This is a single-user localhost app, not an internet-facing or multi-user service.
- `scripts/studio.mjs` and `scripts/mcp.mjs` offer local model control. `scripts/render.mjs` uses installed Google Chrome for unattended renders; FFmpeg supplies local media processing and delivery. Neither executable is distributed by the repository.
- `scripts/fixture.mjs` generates synthetic test audio. Browser tests use a temporary server and do not need the downloaded library. `reports/*-provenance.json` holds sample metadata only; no licensed recordings are shipped. The optional acquisition script verifies pinned recordings before storing them in ignored `samples/cinescore-starter/`; the installer checks the hash again before local registration.
- `scripts/intelligence/` contains CPU-only WAV feature extraction, incremental relative-path indexing, SQLite musical knowledge and preference storage, instrument compatibility, and deterministic composition/evaluation interfaces. Its database is separate from the studio project database and stays under ignored `.runtime/` by default. The configured source-audio root is never copied into the repository.

See [the integration contract](CONTRACT.md) and [model guide](MODEL-GUIDE.md). Back up private projects separately from source control.

## Large-session design

The arrangement mounts an overscanned window of rows and clips and retains unchanged rows across edits and scroll. Waveform analysis and transport share sample-rate-keyed decoded audio, with two concurrent decodes and a 128 MiB shared LRU. Live playback retains a separate working set (512 MiB); it reports an error rather than silently dropping decoded tracks if the set cannot fit. These are cache budgets, not process memory limits. Offline export retains its selected render buffers for the duration of the job.

SQLite stores independent project heads with stable IDs and a global edit fence. Project switches are transactional and broadcast the active state to existing clients. The local sample index reads metadata without decoding, reuses its index for 30 seconds, and copies source bytes into content-addressed storage only on placement. Proxy generation and loudness analysis use bounded local FFmpeg jobs.

The AI sample index stores relative source paths, fingerprints, acoustic features and human feedback. Reindexing skips entries with an unchanged size and modification time; `--full` recomputes the content hash and analysis. WAV is the built-in acoustic decoder; other formats use metadata retrieval until a codec adapter is installed. Local search uses explainable tag/text and acoustic similarity scores, plus instrument compatibility. The deterministic music director emits revision-safe MIDI edit operations and accepts injected symbolic providers and measurement/refinement callbacks.
