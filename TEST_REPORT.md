# Test report

## AI-native intelligence checkpoint (`codex/ai-native-studio`)

- `npm run test:unit`: **50 passed**. This includes deterministic feature extraction, incremental and cancellable sample indexing, safe SFZ metadata linking, indexed SQLite retrieval, musical profiles and preference learning, instrument compatibility, MIDI composition planning, MCP tool contracts, and existing studio regressions.
- Focused intelligence suite (`node --test tests/intelligence-*.test.mjs`): **35 passed**.
- Synthetic API acceptance (`node scripts/qa.mjs tests/intelligence-api.spec.mjs`): **1 passed**. It creates a tiny WAV/SFZ fixture, indexes and searches it, plans and applies editable MIDI, and records feedback through the authenticated localhost API.
- Syntax checks and `git diff --check` passed.
- The full browser suite is not verified in this cloud runtime: its configured Chrome executable is unavailable. Existing local-machine measurements below predate this cloud checkpoint and were not repeated here.
- No real sample library was available in this checkout or analyzed. Search ranks explicit metadata/tags and deterministic acoustic features; it does not claim pretrained embeddings or artist-model training. SFZ definitions are catalogued as metadata and are not represented as playable instruments.

Run the local pipeline with `SAMPLE_CATALOGUE_ROOT=/path/to/samples CINESCORE_INTELLIGENCE_DB=.runtime/intelligence.sqlite npm run intelligence -- index`.

## Audio-engine checkpoint (`4bfcefd`)

- `npm run test:unit`: 14 passed, including actual OfflineAudioContext low-pass DSP response, short mixer ramps, scheduled note-edge behavior, and stale decode repair.
- `npm test`: 29 browser/API tests passed; 1 opt-in soak skipped.
- The 32-track Chrome check reported 124 ms startup, 16.7 ms median and p95 animation intervals, 26.6 MB JS heap, and a live master meter. These figures are synthetic browser measurements, not an attended device-underrun test.
- SFZ/SF2 engine integration remains pending; no unsupported instrument is represented as playable.

## Responsive UI checkpoint (`480fc80`)

- `npm run test:unit`: 12 passed.
- `npm test`: 28 browser/API tests passed; 1 opt-in long playback soak skipped by default.
- The visual acceptance test passed at 1440×900 and 1024×768. The compact screenshot check covers the project-action header and Inspector fields. UI workstream screenshots are under `.worktrees/ui/test-results/visual-studio-studio-contr-abf0b--desktop-and-compact-widths/` while that worktree is retained.
- `git diff --check` passed. The checkpoint changes only `public/index.html`, `public/layout.css`, and `public/studio.css`; no samples or runtime data were staged.

## Large-session and workspace checkpoint

- Preserved the original 22 browser/API and 2 unit checks. Added checks for timeline windowing (240 tracks), independent project heads and stale writes, catalogue and preview, video proxies, loudness and mastering, decode sharing and bounds, SFZ onboarding, compact layout, and a configurable synthetic soak.
- On Apple M5 (16 GB), 90 seconds of looping 32 synthetic tracks produced 14 wraps, zero sampled silent frames, 16.7 ms median / 16.8 ms p95 animation intervals, and a 116.7 ms worst interval. Chrome used approximately 48% of one CPU core on average; aggregate Chrome RSS fell from 893 MB to 432 MB in the measured process snapshot (reported values are rounded from KiB). The master meter is sampled on animation frames; this is not a device-level glitch or leak test.
- Screenshots at 1440×900 and 1024×768 cover the arrangement and compact piano roll. Automated geometry checks and screenshot text review do not replace a full design audit or attended listening.
- A read-only independent Codex review identified unbounded project complexity and millisecond delivery offset rounding. The API now enforces arrangement limits and resamples source delivery to 48 kHz for sample-based delay. Dependency audit returned zero known vulnerabilities at review time.
- The real local catalogue indexed 22,639 supported recordings: 2.8 seconds cold, roughly 5 ms cached search. No real session, sample payload, or private path is committed.

Run the optional soak with `CINESCORE_SOAK_SECONDS=90 npm test -- tests/session-benchmark.spec.mjs`.

## Media API recovery (`develop`)

Reproduced HTTP 500 for GET and HEAD against a registered asset replaced by a self-referencing symlink. The regression now checks HTTP 422 for normal reads, range reads and source delivery, then checks HTTP 206 and the original bytes after re-import. Existing missing-file, truncated-file and concurrent repair checks still pass. The full isolated suite passed 22 browser/API checks and 2 format unit tests after synchronizing a drum sequencer assertion with the browser redraw. No production media or saves were used.

## Starter instrument acquisition (`develop`)

Verified the download and SHA-256 of all ten upstream CC0 files in an isolated workspace. Re-running acquisition verified the existing copies; first registration returned ten assets and a repeat registered zero duplicates. The browser/API suite passed all 22 checks, and both format unit tests passed without requiring the library.

## Initial GitHub baseline

Verified on Apple M5 with Node 26.7.0, Google Chrome, and FFmpeg/FFprobe 9.0.1. Run from the checkout root:

```sh
npm ci
npm run test:unit
npm test
```

- Installation succeeded; npm reported no known vulnerabilities at verification time.
- Format unit tests: **2 passed**. Browser/API acceptance: **22 passed** after correcting a test race that read the database before the sequencer had repainted.
- Coverage includes ten-track non-silent browser master playback, MIDI, mix exports, media repair, named copies, API revision conflicts and live updates, video stepping and MP4 export, and byte-identical browser and AI WAV exports for the same synthetic arrangement.
- The short 32-track test measured 967 ms to ready and 16.7 ms median and p95 animation-frame intervals. It is not a long-session, system-memory, or audio-glitch benchmark.
- Test assets are generated locally. No sample library, film assets, or personal saves were used. Audio-graph measurements are not attended speaker or headphone verification.
