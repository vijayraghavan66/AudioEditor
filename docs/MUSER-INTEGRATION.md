# Muser local integration

CineScore can inspect and render an already installed Muser project through its local CLI. Muser is a deterministic structured-project and audio-rendering engine; it does not create a complete score from a text prompt by itself. The Music Director or another composition model supplies musical intent, while Muser validates, expands, renders, analyzes, and exports the structured project.

No Muser binary, private sound library, sample pack, or model is bundled. Configure the executable and the project root for the machine running CineScore:

```sh
export MUSER_CLI_PATH="muser"
export MUSER_PROJECT_ROOT="./muser-projects"
npm start
```

`MUSER_CLI_PATH` may name an executable found on `PATH` or a configured executable path. `MUSER_PROJECT_ROOT` is the root for Muser project files and DAW exports; project files outside that root are rejected. The child process gets only the standard local runtime variables plus the Muser sound-library variables `MUSER_SFZ_PATH` and `MUSER_SERUM_PATH` (additional variables must be explicitly allowlisted when constructing the adapter in code). It runs without a shell, has a timeout, and bounds captured output.

The adapter exposes these operations:

- `discover()` queries `muser instruments --json`, `muser sounds list --json`, and `muser effects --json`. It removes machine-local file paths from catalogue metadata before returning it to the application.
- `validate(projectFile)` performs bounded JSON structure checks, then runs `muser validate`.
- `importProject(projectFile)` validates the project, exports expanded MIDI with `muser midi`, obtains visualization data with `muser export-data`, and returns editable MIDI tracks plus the project's section/form and automation metadata. It does not mutate the Muser project or CineScore arrangement.
- `render(projectFile)` runs `muser render` and returns WAV bytes for local preview handling.
- `analyze(projectFile)` returns Muser's textual arrangement/listening report.
- `exportDaw(projectFile, relativeOutputDirectory)` invokes `muser export-daw` within the configured project root.

Muser exports MIDI with one instrument track per channel/program, including generated drum patterns. CineScore reads those events as editable tracks; track names, program/channel metadata, Muser sections, form, and automation remain available for mapping and visual review. The application should map each imported track against the indexed local sample catalogue and let the user inspect/select the result. A Muser instrument name does not imply a matching local sample was found.

The structural validator accepts project files up to 8 MiB, 64 tracks, 1,024 clips, 50,000 explicit notes, and 1,024 automation lanes. Muser can author other procedural forms such as ABC, step grids, chordal clips, or generative drums; the CLI MIDI export expands them before import. Full project persistence and plugin-specific state remain in the original `.muser.json` file. CineScore imports the resulting MIDI and bounded metadata, rather than copying plugin state or external audio assets into its own project.

The adapter can be tested without Muser installed:

```sh
node --test tests/muser-adapter.test.mjs
```
