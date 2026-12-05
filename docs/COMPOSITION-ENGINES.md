# Pluggable symbolic composition engines

CineScore accepts optional local composition-engine adapters. The studio owns the project, sample catalogue, review flow, audition, and rendering; an engine owns only symbolic note generation. A provider returns normalized tracks, which CineScore validates, enriches with its musical profile and local sample search, then stores as a revision-fenced proposal. Creating a task does not edit the arrangement. A user must inspect and approve a proposal before application.

## Adapter contract

Configure `CINESCORE_COMPOSITION_ENGINE_MODULES` as a JSON object mapping a stable provider ID to a local JavaScript module path. Paths may be absolute or relative to the CineScore working directory.

```sh
export CINESCORE_COMPOSITION_ENGINE_MODULES='{"my-engine":"./adapters/my-engine.mjs"}'
npm start
```

An adapter exports `createProvider({ provider })` and returns:

```js
export function createProvider({ provider }) {
  return {
    name: 'My symbolic engine',
    capabilities: ['compose', 'symbolic-notes'],
    async generateNotes(input, { signal, onProgress }) {
      // Call a local engine/service and normalize its result to tracks.
      // Return [{ role, name, instrument, notes: [{ pitch, start, duration, velocity }] }].
      return [];
    },
  };
}
```

The input contains the scene brief, production profile, seed, and current draft tracks. Notes use MIDI pitches 0–127, seconds from cue start, positive durations, and velocity 0–1. Results are bounded to 16 tracks and 2 MiB, then pass the same note and timeline validation as the built-in director. Adapters receive an abort signal and may report progress. The server applies a timeout and does not pass the project write token, database, audio bytes, or an apply callback.

Modules are trusted local code loaded into the CineScore server process. Keep heavyweight engines in their own local HTTP service or subprocess and let the adapter speak only to that configured endpoint. This keeps model dependencies and licensing separate from the studio runtime. Never configure a provider endpoint that can access the public internet unless the user explicitly intends that data flow.

### Direct local CLI adapter

For engines that expose a command line, configure `CINESCORE_COMPOSITION_ENGINE_COMMANDS` as a JSON object. CineScore starts the executable directly with `shell: false`, sends one JSON request on stdin, and expects one JSON array of symbolic tracks on stdout. Arguments are passed as an array; shell expansion and command interpolation are not performed.

```sh
export CINESCORE_COMPOSITION_ENGINE_COMMANDS='{"text2midi":{"command":"python3","args":["./adapters/text2midi_bridge.py"],"cwd":"./engines/text2midi","name":"Text2MIDI","capabilities":["compose","symbolic-notes"]}}'
npm start
```

The bridge owns engine-specific prompt formatting, MIDI decoding, and normalization to the same track shape as the module contract. Configure paths relative to the CineScore working directory. The child receives only `PATH`, home/temp variables, `VIRTUAL_ENV`, and names explicitly listed in its `env` allowlist; it does not inherit the studio's full environment by default. CLI output is capped at 2 MiB, stderr diagnostics at 64 KiB, and the normal engine timeout and abort controls terminate the child process. Treat the configured executable and bridge as trusted local code. Do not enable optional provider access to the public internet unless that data flow is intended.

## Engine interoperability

- **Tonefold** is a standalone composition application with its own MIDI-capable core and CLI. Use an adapter or export/import bridge around an installed build; do not link its GPL-3.0 code into CineScore or copy its implementation. Its repository describes the core/CLI split and license in the [official project README](https://github.com/vkfolio/tonefold).
- **Text2MIDI** provides a CPU-capable inference path and produces MIDI from a caption. A local adapter can invoke its installed environment and normalize the MIDI into CineScore tracks. The project code is MIT licensed, but model files, training data, dependencies, and generated content still need their own license and provenance checks. See the [official repository](https://github.com/AMAAI-Lab/Text2midi).
- **MIDI-GPT** exposes a local HTTP API and symbolic score representation, suitable for an adapter that sends a constrained score and normalizes the response. Its code is MIT licensed, while the pretrained model weights use a non-commercial research license. Do not enable those weights for commercial use without separate permission. See the [official repository and license notes](https://github.com/Metacreation-Lab/MIDI-GPT).

CineScore does not download or bundle these engines or their weights. The user configures and installs a compatible local adapter. An engine missing from the configuration is not shown in the Music Director selector. The deterministic CPU director remains available without optional models.

### Film-scoring provider selection

The video task uses the same local adapter registry. Select an installed engine by setting `CINESCORE_FILM_COMPOSER` to its registered ID; the chat API may also pass a `composer` ID. An external Z.ai/ZCode call is included only when that task has explicit external-processing consent. Local engines receive the brief and symbolic draft, not the uploaded media. Every response passes the bounded editable-plan validator. Unknown or unavailable providers fail with a task error rather than silently claiming another engine ran.

```sh
export CINESCORE_COMPOSITION_ENGINE_COMMANDS='{"beatflow":{"command":"python3","args":["./adapters/beatflow_bridge.py"],"cwd":"./engines/beatflow","name":"BeatFlow Skill","capabilities":["compose","symbolic-notes"]}}'
export CINESCORE_FILM_COMPOSER=beatflow
```

BeatFlow Skill is licensed GPL-3.0-only and invokes a Python DSL/MIDI workflow. CineScore does not vendor its source. Install and run it separately, then use a small, user-configured bridge that emits the adapter JSON contract above. For Muser, configure an adapter around its installed CLI/library and normalize its structured composition into separate note tracks. Its section and automation metadata can be retained by a richer adapter; the generic note adapter only promises the normalized symbolic-note fields. These choices remain configuration, not a permanent default.

### Optional local production renderer

The composition provider and audio renderer are separate adapters. Without a renderer module the preview uses the lightweight CPU oscillator renderer and labels that limitation. To render with a local sample-backed or DAW-quality engine, configure `CINESCORE_FILM_RENDERER_MODULE` with a trusted module path relative to the CineScore working directory:

```sh
export CINESCORE_FILM_RENDERER_MODULE=./adapters/local-renderer.mjs
```

The module exports `createRenderer({ sampleCatalogueRoot, assetDirectory })` or a renderer object as its default export. `render(plan, { signal, onProgress, sampleCatalogueRoot, assetDirectory })` returns `{ audio: Uint8Array, durationSeconds, sampleRate, rms, peak, renderer, limitations }`; `audio` must be bounded WAV bytes. The renderer runs locally in the server process and may use the configured library paths. Treat it as trusted code. Mapped registered samples are applied to the editable plan before the initial render; revisions use the same renderer and mapping-bearing plan.

## Structured tools

The stdio MCP exposes engine discovery and a persistent supervised task lifecycle:

1. `list_composition_engines` reports configured engines and capabilities.
2. `create_composition_task` queues a persistent task and returns its ID.
3. `get_composition_task` inspects progress, proposal, and source revision.
4. `cancel_composition_task` or `retry_composition_task` controls generation.
5. Audition the proposal in the Music Director. Call `approve_composition_task` only after explicit user approval and with the exact proposal revision.

The existing structured edit tools continue to cover track creation, audio placement, MIDI note edits and bounded track/range transposition, mix controls, cues, loops, version history, profile feedback, sample retrieval, and render/evaluation operations. Range transposition selects MIDI notes whose onset is within `[start, end)` and rejects an edit if any resulting pitch would leave the MIDI range. Engine output is never trusted to select arbitrary local paths or directly mutate a saved project.

### Import generated MIDI and map local samples

1. Upload the generated `.mid` file through the Media Pool or `npm run studio -- upload FILE`, then call `list_assets` to obtain its content ID.
2. Call `prepare_midi_import` with the asset ID and current project revision. It groups notes by source track, MIDI channel, and program; returns bounded `add_track`/`add_note` operations; and searches the indexed local catalogue by instrument family.
3. If a returned candidate fits, call `import_sample_candidate` with its `contentId`, then call `prepare_midi_import` again with `{program, channel, assetId, rootPitch}` in `sampleMappings`. The instrument receives a sample zone only after the candidate is registered in the local managed asset pool.
4. Inspect the operation list and apply it with `apply_edits` at the returned revision. If the project revision changed, prepare it again.

Automatic MIDI import currently starts each mapped program with one selected sample zone and root pitch. After import, `apply_edits` can use `set_midi_instrument` to assign up to 128 registered zones to an existing MIDI track. Zones may include key and velocity ranges plus an articulation label; MIDI note edits can carry the matching articulation. The renderer and piano-roll audition prefer zones that match the note's pitch range, velocity and articulation, then choose the nearest root pitch. This is useful for explicit hand-authored maps and for SFZ definitions translated by a local tool. Automatic import does not yet expand SFZ regions into articulation layers. Percussion parts remain separate and should be mapped to individual one-shot samples when the source MIDI assigns different drum pitches.

## Verification

`npm run test:unit` covers adapter loading, capability filtering, output bounds, cancellation propagation, and MCP tool safety. `node scripts/qa.mjs tests/ai-tasks.spec.mjs` runs a deterministic fixture adapter through the actual API and checks that generated notes stay review-only before approval.
