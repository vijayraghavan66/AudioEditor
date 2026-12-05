# CineScore development status

## AI-native Studio checkpoint

The current feature branch builds on the sample-intelligence foundation and adds a reviewable Music Director workflow, structured MIDI import, pluggable symbolic composition engines, and improved instrument/sample mapping.

- The Music Director creates persistent, supervised composition tasks. Providers return bounded symbolic proposals; applying them requires explicit approval against the exact project revision.
- The local sample browser supports explainable retrieval, instrument compatibility, A/B audition, production profiles, and explicit preference feedback.
- Composition engines use a configurable adapter contract. External source code and model weights are not bundled.
- MIDI import groups parts by program/channel. AI tools can remap existing MIDI tracks to registered local sample zones, including key ranges, velocity layers, and articulation labels.
- Sample and instrument paths are configurable. Local catalogue identifiers and generated manifests are supplied at runtime and are not embedded in source.

## Verification

`npm run test:unit`: **84 passed**. Focused API acceptance for supervised composition, synthetic sample intelligence, and MIDI import: **6 passed**. Python and JavaScript syntax checks and `git diff --check` passed. Full browser interaction could not be verified because Chrome is unavailable in the current runtime. External provider calls, a private sample catalogue, and local speaker playback were not tested.

## Local setup

Set `SAMPLE_CATALOGUE_ROOT` to the local samples directory when it is outside the checkout. Use `CINESCORE_INTELLIGENCE_DB` to choose the SQLite index location. Music-engine scripts accept local role-to-ID JSON through their documented environment variables. Keep those values, generated manifests, recordings, renders, project data, and credentials outside Git.

Run the studio with `npm start`, the CPU unit suite with `npm run test:unit`, and browser/API acceptance with `npm test` in an environment with a supported Chrome installation.

## Branch safety

Integrate feature work into `codex/cloud-ai-intelligence` and target pull request #1 at `develop`. Keep `main` and `develop` unchanged. Use fast-forward publication only; never force-push. Review all public changes for credentials, personal paths, private user data, binary assets, and license restrictions before publishing.
