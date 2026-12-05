# Development status

The baseline contains multitrack audio/MIDI and mix editing, localhost project persistence and recovery, synchronized picture preview and cues, browser exports, and revision-safe CLI/MCP editing and export. The optional synthetic starter is not the original villain score. The original sources are not included.

## Branch and publication policy

- `main` holds the published baseline. `develop` is the lead integrator's active branch.
- Give each independent agent a scoped branch or isolated worktree off `develop`; agree on file ownership first. Agents hand back a diff or commit and tests. Only the lead integrator publishes integrated `develop` checkpoints.
- Before each push: review the staged diff, check for secrets, personal paths, user data, binaries and license restrictions, and run relevant tests. Use descriptive commits. Update this status and the test report with meaningful milestones.
- Fetch before integrating and push fast-forward updates only. If the remote has advanced, reconcile it without rewriting history. Never force-push.
- Keep all real projects, generated media, downloads and runtime backups out of Git. Sample usage rights do not automatically grant redistribution rights; do not add third-party recordings or instrument banks to the repository.

## Latest development checkpoint

### AI-native sample and composition intelligence (`codex/ai-native-studio`)

Implemented on a feature branch from `develop`, with four isolated workstreams for sample search, SQLite knowledge retrieval, composition planning, and instrument compatibility. The integration adds:

- Configurable, incremental WAV catalogue indexing with bounded extraction, cancellation, stable relative paths, per-file errors, and safe SFZ metadata links. The real user library remains excluded from Git and was not present or analyzed in this cloud checkout.
- Deterministic acoustic features and explainable retrieval from tags, text, and acoustic vectors; indexed musical facts; GM/SFZ instrument metadata and context-based compatibility ranking.
- Hardware-independent production profiles, explicit preference feedback, deterministic editable MIDI plans, objective WAV checks, CLI commands, authenticated localhost APIs, and ten MCP tools. Plans are reviewed and applied using the existing revision-safe edit path.
- A small synthetic WAV/SFZ API fixture and regression coverage. Generated output does not train on or imitate named artists; provider/model adapters remain injectable.

Current cloud verification: `npm run test:unit` **50 passed**; `node --test tests/intelligence-*.test.mjs` **35 passed**; synthetic API acceptance **1 passed**; syntax checks and `git diff --check` passed. The full browser suite could not be run successfully because this cloud runtime lacks its configured Chrome executable. Commit `29e6068` is local on the feature branch. Publishing failed because this checkout has no GitHub HTTPS credentials; the connected GitHub integration is read-only, so no remote branch or PR was created. `develop` and `main` were not changed.

Added windowed arrangement rendering, shared decode caching, local sample search and preview, independent project heads, opt-in video proxies, offline loudness measurement and optional WAV/MP3 mastering. Subset SFZ onboarding is available via the CLI. Import-time and edit-time audio guardrails are documented in the architecture.

Audio-engine checkpoint `4bfcefd` adds short gain/pan/mute ramps, click-safe transport releases, clip-boundary fades, stable-ID decoder injection, and stale-decode repair fencing. Real DSP and cache-race regressions are covered. Full SFZ playback remains in progress; the current engine adapter does not claim that every library definition is playable.

### Earlier checkpoints

The responsive UI checkpoint `480fc80` is integrated on `develop`. It keeps project actions grouped at compact widths, improves Inspector sizing, adds semantic workspace landmarks and a keyboard skip link, and preserves the existing editor selectors. The 1440×900 and 1024×768 browser checks passed.

Managed-media reads and source-delivery validation now reject damaged asset entries, including symlinks, with HTTP 422 and exact-file recovery guidance instead of an HTTP 500. Re-import uses the existing asset ID, so clips keep their references.

Added opt-in acquisition and local registration of ten checksum-pinned CC0 starter recordings. The downloaded files stay outside Git; the 20–30 GB library is neither needed nor indexed by this feature.

## Known limitations

SoundFont and full SFZ playback are not implemented. Piano-roll interaction is not fully virtualized. The existing 90-second villain score could not be located and was not loaded or replaced. Headless Chrome measurements are not a 120 Hz, multi-hour leak, audio-device underrun, or attended speaker verification.
