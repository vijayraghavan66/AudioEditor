# Test report

## AI-native Studio checkpoint

- `npm run test:unit`: **84 passed**. Coverage includes provider adapters, durable task recovery and approval, composition engine contracts, MIDI parsing/import, articulation and velocity-layered sample-zone selection, deterministic audio processing, sample search, SQLite musical retrieval, preference learning, configurable local sample-role mappings, and the existing studio regressions.
- `node scripts/qa.mjs tests/ai-tasks.spec.mjs tests/intelligence-api.spec.mjs tests/midi-import-api.spec.mjs`: **6 passed** against the isolated synthetic runtime. This includes a fixture composition engine, review-only task proposals, approval and stale-revision checks, deterministic sample indexing/search/planning, MIDI import and sample-map validation.
- Python and JavaScript syntax checks and `git diff --check` passed. Local sample identifiers are supplied through environment configuration; none are embedded in the published source.
- The full Playwright suite is not verified in this environment because Chrome is unavailable. Browser interaction and device playback remain for local verification.
- Provider tests use injected responses; they do not contact external services. Audio/catalogue pipeline acceptance uses generated synthetic fixtures. No private audio collection or instrument bank is included in these tests.

## Earlier regression coverage

The repository also contains tests for the sample catalogue, musical knowledge store, instrument compatibility, production profiles, preference learning, Indian-music constraints, DAW rendering, timeline interactions, and local media handling. Use `npm run test:unit` for the CPU-compatible suite and `npm test` for the full browser/API suite when a supported Chrome installation is available.
