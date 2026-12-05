# Use CineScore with an AI client

Start CineScore Studio before connecting your AI client. The client may run locally while using its own model provider. The studio does not transmit media to that provider; the client can choose what tool results it exposes to its model. Enable this bridge only for a client you trust with the current arrangement and its metadata. Plain browser use never requires this connection.

## Codex and other MCP clients

```sh
cd AudioEditor  # or your local checkout
codex mcp add cinescore -- node "$PWD/scripts/mcp.mjs"
```

Start a new Codex session after registration. Other MCP clients can start `node` with the absolute path to `scripts/mcp.mjs` as an argument, using stdio transport. Use the `PORT` environment variable only if the studio is listening on a nondefault port. The server is loopback-only and the bridge does not expose filesystem reads, arbitrary commands, or the write credential to the model.

Try: “Read the current CineScore project. Keep the existing audio intact. Add a live MIDI track called Reveal with an original four-note idea around the playhead time I supply, and add a cue at the same time. Report the resulting revision.”

## CLI and atomic batches

```sh
npm run --silent studio -- get
npm run --silent studio -- assets
npm run --silent studio -- schema
npm run --silent studio -- upload /absolute/path/to/a-recording.wav
```

Use the latest `revision` value in your batch, not the illustration below. Declare track IDs explicitly so later operations in the same batch can reference them. Times are seconds; gain and velocity are linear. `schema` gives the exact operations and arguments, including routing to the correct track, MIDI note editing, and placement by registered audio ID.

```json
{
  "revision": 0,
  "label": "Add a reveal cue and sketch",
  "operations": [
    {"op":"add_track","id":"reveal","name":"Reveal","kind":"midi","instrument":"triangle"},
    {"op":"add_note","track":"reveal","pitch":62,"start":2,"duration":0.75,"velocity":0.8},
    {"op":"mix_track","track":"reveal","gain":0.4,"pan":0},
    {"op":"add_cue","name":"Reveal","time":2}
  ]
}
```

Save that as `batch.json`, then run `npm run --silent studio -- apply batch.json`. Use `apply -` to read stdin. A successful batch creates one durable revision and appears in **Activity**. If any operation is invalid, nothing is committed. If another edit won the race, inspect the new state and replan rather than retrying unchanged. Clip and note removals require `allowRemoval: true`; clients should get explicit human approval first. Restore committed model edits through **Export → Version history**. For advanced whole-project settings, the existing low-level `get`/`put` workflow remains available to trusted local scripts; use a versioned snapshot and inspect the diff before submission.

The `export_project` tool renders the saved revision using the same Web Audio engine as the browser. It supports `wav`, `mp3`, `stems`, `mp4`, and `bundle`; it writes a new file under `../exports/` relative to the checkout root and returns its path. Pass `range: "loop"` for a selected audio region. For movies, set `soundtrack` to `music`, `source`, or `combined`. Install the workspace dependencies with `npm ci`; automated export needs Google Chrome and MP3/MP4 also need FFmpeg. From a terminal, use `npm run studio -- export wav REVISION`, substituting the actual revision.

Use the project shelf tools to list named copies, save the current revision under a name, and reopen a copy. Reopening requires the exact current revision and `approved: true` after human confirmation; it makes a new revision, so the previous arrangement stays in history. The shelf references local assets rather than making a backup; export a project bundle to move or back up media.

The bridge does not upload a file by path or report a live browser playhead. Import media via the browser or CLI. The service has one open arrangement per runtime. An externally committed revision is not added to browser undo; it is recoverable via version history.

## Sample intelligence and composition planning

Connect the MCP bridge as above, then use `intelligence_status` and `index_sample_library` to build the local index. Search via `search_samples`, create an editable scene plan with `plan_composition`, and inspect its returned operations before applying them through `apply_edits` at the latest revision. `evaluate_composition` accepts objective measurements from a local render; it does not make a subjective quality claim. The new CLI also exposes indexing, search, profiles, preference feedback, planning, and WAV evaluation:

```sh
npm run intelligence -- status
npm run intelligence -- index
npm run intelligence -- search "low distorted impact"
npm run intelligence -- plan brief.json --profile cinematic-reveal --seed 17
npm run intelligence -- evaluate plan.json --audio local-render.wav
```

Set `SAMPLE_CATALOGUE_ROOT` and `CINESCORE_INTELLIGENCE_DB` to configure the local library and SQLite index. Only relative sample paths and metadata enter the index. See [AI-native intelligence](docs/AI-NATIVE-INTELLIGENCE.md) for feature limits, filtering, profile feedback, and migration details.

For supervised persistent composition jobs, see [AI task setup](docs/AI-TASKS.md). Generated edits stay in a revision-fenced review proposal until a human approves them.

The built-in **Music Director** dock submits two durable proposals, presents both note layouts and the proposed edit list, and supports local A/B synth audition before explicit approval. The browser stores only task IDs to restore the review; provider credentials remain in the local studio process. Choosing `zcode-ai` sends only the bounded symbolic scene/profile context to the configured provider; it cannot call studio tools or apply edits. Without provider configuration, use the deterministic CPU provider.

For a first local check, start CineScore, open the lower-dock **Music Director**, and enter a brief such as “dark reveal, 96 BPM, D minor, 12 seconds.” To constrain it with supported Indian context, explicitly name both a supported raga and tala, for example “Hindustani raga Bhairavi, tala Teentaal, tonic D.” Inspect the paired MIDI previews and operation list, then approve one option. These previews synthesize the plan's MIDI tracks only; sample recommendations are auditioned separately through **Browse local samples**.
