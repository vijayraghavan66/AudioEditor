# CineScore Studio

A local-first arrangement editor. No build server, cloud account, AI model, or Majiks installation is needed. Node.js 24+ is required. FFmpeg is used for browser media exports and picture-audio extraction. FFprobe and Chrome are used for acceptance tests. Chrome is the tested browser. See [the integration contract](CONTRACT.md) and [research](reports/research.md).

```sh
git clone https://github.com/vijayraghavan66/AudioEditor.git
cd AudioEditor
npm ci
npm start
```

`main` is the published baseline; active development is on `develop`. The `samples/` library and private runtime data are intentionally excluded. See [architecture](ARCHITECTURE.md), [development status](DEVELOPMENT_STATUS.md), and [test report](TEST_REPORT.md).

On macOS this opens `http://127.0.0.1:4317`. Pass `npm start -- --no-open` for a headless launch. Run `npm ci` after checkout. The browser editor does not use a bundled runtime; the optional MCP and CLI exporter uses Playwright Core to run the same mixer in locally installed Google Chrome. Press **Play** or **Space** to unlock browser audio. Ruler click seeks; Shift-drag on the ruler sets a loop. Drag audio clips to move them, and drag clip edges to trim. Select a clip and press `S` to split at the playhead. Use ⌘Z / ⇧⌘Z to undo / redo, ⌘D to duplicate, ⌘C / ⌘X / ⌘V to copy / cut / paste, and Delete to remove a selected clip or note. Double-click the piano grid to create a note. The mixer meters real Web Audio output. Export renders the arrangement, not a reference track. Click the project name to edit session settings.

## Start scoring

The default screen is the chat-first **Chat** workspace: describe music, attach a scene or reference audio, review task progress and timestamped cues, audition versions, and open the exact score proposal in **Studio** for editing. For video scoring, provider-consent behavior, synthetic acceptance and real-Mac acceptance steps, see [Chat-first film scoring](docs/CHAT-FIRST-FILM-SCORING.md).

1. Open **Quick Start**, then import stems, MIDI, or picture. On an empty arrangement you can **Load synthetic starter** to explore a three-track, editable cue. It is optional and never replaces a nonempty arrangement.
2. Press **Play** to unlock audio. Click the ruler to seek and Shift-drag to loop. Change **Ruler display** to **Timecode** for picture work (non-drop-frame labels).
3. Shift-click or ⌘-click audio clips to edit them as a group. Drag to move the group without changing internal timing. To crossfade, overlap two adjacent clips on the same track, select both, and click **Crossfade**. It sets linked linear fades over the overlap; the Inspector can edit those fades individually.
4. Export audio, stems, or picture using **Export…**. Save a **Project bundle** for portable recovery and use **Version history** to restore earlier arrangements.

## Your media

A fresh checkout opens an empty project. Import your own media, or use the optional synthetic starter. Tests generate their own tones with `scripts/fixture.mjs` and synthetic picture with FFmpeg. They do not need the sample library. No personal projects or recordings are distributed.

For optional recorded instruments, run `node scripts/acquire-starter.mjs` from the checkout. It fetches ten CC0 recordings from pinned upstream revisions, verifies each SHA-256, and stores the files and attribution in ignored `samples/cinescore-starter/`. Restart the studio to register them, or run `node scripts/install-library.mjs` against the running studio on the same `PORT`. The separate **Browse local samples** control lists supported recordings in local `samples/`, with paginated search, on-demand preview, and placement at the playhead. It is not required for the starter workflow. See [SFZ instrument onboarding](docs/SFZ-ONBOARDING.md) for custom multisamples.

## Codex control

Start with the [AI client and CLI guide](MODEL-GUIDE.md), which covers Codex MCP setup, tool schemas and atomic batches. Use **Activity** to see what was actually committed.

For low-level control, run `node scripts/studio.mjs get > session.json`; edit `project` without changing `revision`; then run `node scripts/studio.mjs put session.json "Describe batch"`. The entire project is committed atomically, stale revisions are rejected, and an open browser receives the new revision. `node scripts/studio.mjs upload FILE` registers a local audio/video/MIDI file and prints its content-addressed ID. The CLI obtains a local bearer token and does not store it in the project.

## Backups and recovery

Quit the server before copying `.runtime` in its entirety (database, any SQLite sidecars, media and metadata). Also copy source-media manifests and the preserved media folder if present. Restore into a separate copy of the studio while stopped, then start and verify the arrangement and media. Do not delete the original runtime when validating a backup. Existing source files are not edited by the browser.

## QA

Run `npm run test:unit` and `npm test`. The browser runner uses an isolated temporary runtime and a free localhost port; do not aim individual Playwright specs at production. See [test report](TEST_REPORT.md).

### Import the original score when available

Run `node scripts/import-villain.mjs --help` for the manifest fields. Then run `node scripts/import-villain.mjs /absolute/path/to/manifest.json` against the empty studio. The importer verifies media metadata, checks optional SHA-256 declarations, copies the sources without rewriting them, retains a hashed baseline manifest, and opens the ten stems at their declared offsets with reference master and MIDI muted.

### Scored movie (CLI)

Export the score as WAV, then run `node scripts/mux-score.mjs ORIGINAL.mp4 SCORE.wav SCORED.mp4`. This command replaces the rendered movie's audio with the score and preserves the source files. Use a score aligned to the start of the original picture.

## Studio workflows

- **Export…** renders WAV, MP3, aligned stereo stem ZIPs, and scored MP4s. Choose **Render loop region** for a region export. Stems are rendered in isolation through their track and bus chain; they are not guaranteed to sum to the master when nonlinear effects are shared. A compatible picture is stream-copied; otherwise the export retries as H.264. Picture and source assets are unchanged.
- Use **Version history** in Export to restore a durable snapshot as a new revision. Open a `.cinescore` bundle from the Media Pool; it contains the arrangement and referenced media, not all pool contents or previous revisions. Imports verify asset checksums. Copy `.runtime` separately for a complete backup. A bundle can also serve as a project duplicate without mutating source media.
- The inspector edits per-track DSP, shared bus routing, gain/pan automation points, and sidechain ducking. On the piano roll, Shift-click toggles note selection; tools support quantization, chords, scale highlighting, velocity, and preview. The small VSCO starter library is registered at startup when present.
- The Picture dock shows source-video thumbnails and preview, allows frame stepping and extracting the picture's original audio as a separate editable track. If exporting in Combined mode, do not also leave that extracted track audible unless you intentionally want the original source twice.
- Click Hide dock or drag its top divider to reclaim workspace. The size is remembered locally.

The studio preserves old databases. First launch creates a snapshot of the current project; revisions that predate the history feature cannot be retrieved from the new snapshots table.

See [development status](DEVELOPMENT_STATUS.md) for remaining limitations. Third-party dependencies are recorded in the lockfile, and sample provenance manifests in `reports/` are metadata only, not permission to redistribute other sample packs.

## Large sessions and delivery

Use **Projects** to create and switch between autosaved projects. Named copies remain available as snapshots. To opt into silent picture proxies for preview and thumbnails, open `/?pictureProxy=1`; source-audio monitoring and movie delivery still use the original. **Export → Analyze loudness** measures the unmastered mix. WAV and MP3 can optionally target −16 LUFS / −1 dBTP; stems remain unmastered.

## AI-native sample intelligence

The local CLI and MCP can incrementally index a configured sample folder, search by tags and acoustic features, rank instrument compatibility, learn explicit preferences, and plan editable MIDI cues. **Browse local samples** adds an intelligent-match mode after indexing. Audio stays local; SQLite stores only relative paths, fingerprints, metadata, and measurements. See [AI-native intelligence](docs/AI-NATIVE-INTELLIGENCE.md) for setup, limits, commands, and API/MCP operations.

Optional symbolic composition engines can be connected through local adapters; generated notes remain supervised proposals in the Music Director. See [composition engine adapters](docs/COMPOSITION-ENGINES.md) for the contract, structured tools, local setup, and third-party license boundaries.

## Music Director and supervised composition

Open **Music Director** in the lower dock and describe a scene. CineScore prepares two composition proposals, shows their MIDI note layouts and edit operations, and lets you audition each variation locally through the DAW's synth renderer. The saved arrangement stays unchanged until you explicitly approve one proposal against its displayed revision. Proposal tasks persist across restarts and resume safely; an edit is never automatically replayed after an uncertain apply.

The deterministic CPU provider works offline. To use the optional Z.ai symbolic-note provider, configure `CINESCORE_ZAI_API_KEY`, `CINESCORE_ZAI_MODEL`, and optionally `CINESCORE_ZAI_PROTOCOL` in the environment that launches CineScore. A custom local provider can be loaded with `CINESCORE_AI_PROVIDER_MODULE`; details and limits are in [supervised AI tasks](docs/AI-TASKS.md). No provider key is stored in a project or sent to the browser.

The Music Director recognizes a small curated set of explicitly named Indian raga/tala pairs and tonic values. This is a constraint-based composition aid with provenance and confidence labels, not a full theory corpus. In **Browse local samples → Intelligent match**, choose a production profile, filter by instrument family/role, scene, key, mode and tempo, compare two local previews A/B, and record explicit sample feedback. The local preview uses MIDI oscillators; retrieved samples are auditioned separately in the sample browser.
