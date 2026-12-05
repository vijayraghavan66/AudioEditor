# AI-native sample intelligence

CineScore's intelligence tools run inside the local Node process and use SQLite under `.runtime/`. They do not upload audio, call a hosted model, or require Apple Silicon, MPS, or MLX. `SAMPLE_CATALOGUE_ROOT` selects the local sample folder; by default it is `samples/` under the checkout. `CINESCORE_INTELLIGENCE_DB` selects the index file; by default the DB filename is derived from a hash of the configured root so two libraries with the same relative filenames do not share an index. The original root path is not stored in that filename or the database.

## Index a local library

```sh
npm ci
npm start
# In another terminal, from the checkout:
npm run intelligence -- status
npm run intelligence -- index
npm run intelligence -- search "low distorted impact" --limit 20
```

To point at a library outside the checkout, set a relative or absolute environment value for the local process:

```sh
SAMPLE_CATALOGUE_ROOT=../AudioSamples npm start
SAMPLE_CATALOGUE_ROOT=../AudioSamples npm run intelligence -- index
```

The indexer stores stable relative paths, file size and modification time, content SHA-256, extracted metadata, acoustic features, and preference records. It never copies audio into SQLite or Git. Each file is indexed as it is visited; a later run skips files whose relative path, size, and modification time still match. Use `npm run intelligence -- index --full` to re-hash and re-analyze every file, including files whose content changed while preserving size and timestamp. `Ctrl+C` stops a CLI indexing run; saved rows remain available for the next incremental pass.

WAV PCM and IEEE-float files receive deterministic CPU feature extraction: duration, sample rate, channel count, RMS, peak, silence ratio, zero-crossing rate, spectral centroid, spectral rolloff, and a heuristic tempo estimate. Other supported audio extensions remain searchable by filename and indexed tags; they need a codec adapter for acoustic analysis. Tempo and spectral measurements are heuristics. The engine does not infer a reliable key from audio.

The catalogue derives initial tags and instrument families from file and folder names. These are marked as heuristics, not verified instrument labels. SFZ definitions are parsed for region, pitch-range, and sample-reference metadata only. References are linked only after checking that they resolve inside the configured library root. This does not implement complete SFZ playback or parse proprietary sampler formats.

## Search and preference learning

```sh
npm run intelligence -- search "dark low hit" --family "Percussive"
npm run intelligence -- search "" --reference SAMPLE_ID --limit 20
npm run intelligence -- profiles
npm run intelligence -- knowledge "villain reveal"
```

Search combines weighted filename/tag matches, normalized acoustic-vector similarity when a reference sample is supplied, contextual instrument compatibility, and explicit sample feedback. Results include score components and explanations. This is local metadata-and-feature retrieval; it does not use a pretrained text/audio embedding model. A future model adapter can be injected without changing the storage contract.

Profiles store explicit, bounded preferences. Ratings such as `like`, `use`, `skip`, and `dislike` affect sample ranking within their selected profile and context. Density and intensity corrections affect later composition plans. These operations learn from user feedback; they do not train a model or imitate a named artist.

Example feedback JSON:

```json
{
  "profileId": "cinematic-reveal",
  "sampleId": "<64-character-index-id>",
  "context": "reveal",
  "action": "like",
  "score": 1,
  "details": { "reason": "tight transient" }
}
```

Submit with `npm run intelligence -- feedback feedback.json`. Adjust an existing built-in profile using `npm run intelligence -- adjust-profile cinematic-reveal preferences.json`, where `preferences.json` can contain `{"density":"more","intensity":"less"}`.

## Composition planning and evaluation

Create a JSON scene brief with `duration` and optional `title`, `description`, `bpm`, `key`, `scale`, tension points, and cue points. Then run:

```sh
npm run intelligence -- plan brief.json --profile cinematic-reveal --seed 17
```

The planner creates a deterministic, editable MIDI arrangement from the scene arc, profile, and bounded preference inputs. It can accept an injected symbolic-generation provider or sample retriever. By default, it uses its CPU-only MIDI planner and local indexed samples. It does not claim that the deterministic planner is a trained generative music model. Plans include an `apply_edits` operation batch; read the current project revision before applying it. Applying a plan adds MIDI and cue edits. Recommended audio samples remain separate until a user imports or places them.

### Indian-music planning starter

Scene briefs can optionally select a small curated raga/tala vocabulary. This adds named swara constraints to the generated motif, a tala cycle and subdivision grid, and provenance/limitations in the plan:

```json
{
  "title": "Temple reveal",
  "duration": 12,
  "bpm": 96,
  "indianMusic": {
    "system": "hindustani",
    "raga": "bhupali",
    "tala": "teentaal",
    "tonic": "D"
  }
}
```

Available starter ragas: `bhupali`, `yaman`, `kafi`, `bhairavi` (Hindustani), and `mohanam` (Carnatic). Available talas: `teentaal`, `keherva`, `dadra`, `rupak`, `adi`, and `misra_chapu`. Plans also return role-based sample-search hints for common instruments such as tabla/tanpura/sitar or mridangam/tambura/veena. These are catalogue search terms, not evidence that an instrument exists in the library or that its sample is playable; preview and compatibility review remain necessary. The vocabulary is intentionally compact and inspectable. Its equal-temperament note mapping does not model gamaka, microtonal intonation, full prayoga/phrase grammar, accompaniment, or the variation of a specific tradition. Each record carries provenance and a confidence estimate; have a knowledgeable musician review and refine a result before applying it. Injected symbolic providers are checked against the selected raga pitch classes and eighth-matra timing grid.

To evaluate a locally rendered WAV against objective heuristics:

```sh
npm run intelligence -- evaluate plan.json --audio reveal-render.wav
```

The report uses measured peak, silence ratio, and an estimated tempo where available. The reusable evaluation loop accepts injected render/measure/refine callbacks and is tested with synthetic measurements. The built-in CLI evaluates the supplied render; it cannot judge whether the music feels right or verify playback through a speaker.

## HTTP and MCP

With the local studio running, `/api/intelligence/status`, `/search`, `/profiles`, and `/knowledge` provide read access. Indexing, planning, feedback, preference updates, and application are available through authenticated loopback endpoints. Indexing is asynchronous and returns a job ID; jobs report progress and can be canceled. The existing origin and session-token checks remain active.

The stdio MCP server adds `intelligence_status`, `index_sample_library`, `cancel_sample_index`, `search_samples`, `list_production_profiles`, `plan_composition`, `evaluate_composition`, `record_sample_feedback`, `adjust_production_preferences`, and `search_musical_knowledge`. Use `apply_edits` only after reviewing the plan and reading the latest project revision. MCP tools do not accept arbitrary filesystem paths.

## Verification

```sh
npm run test:unit
node scripts/qa.mjs tests/intelligence-api.spec.mjs
```

The tests generate small deterministic WAV and SFZ fixtures in temporary directories. They do not inspect or claim to have indexed a user's private library. Full browser tests use the Chrome channel configured in `playwright.config.mjs` and require Chrome installed in the environment.
