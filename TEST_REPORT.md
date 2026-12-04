# Test report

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
