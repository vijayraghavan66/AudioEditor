# Recorded SFZ instruments

Use `node scripts/onboard-sfz.mjs PACK_ROOT SFZ_FILE BANK_NAME [--install]` from the workspace. Both paths are workspace-relative; sample paths in the SFZ are relative to `PACK_ROOT`. No samples are downloaded. Without `--install`, the command only prepares metadata. With `--install`, it registers each source with the local Studio asset API, checks that the returned content ID matches the source SHA-256, and leaves the source pack untouched. The generated map is not automatically added to the global instrument selector; use its `sampleMap` in a MIDI track via the project API.

The command writes `manifest.json` and `instruments.json` in the pack root and refuses to overwrite existing files. `manifest.json` records source paths, names, MIME types, sizes and hashes. `instruments.json` uses the existing public instrument-bank shape, with each entry containing `{name, pitch, asset}`. The same entries form `sampleMap` on a MIDI track with `instrument: "sample"` and `sampleBank` set to the bank name. A track template is also available from `prepareSfzPack` in `scripts/sfz-onboarding.mjs`.

## Supported SFZ subset

- `<global>`, `<group>` and `<region>` headers. Global values flow into groups and regions; group values flow into regions; region values override inherited settings.
- `sample=`, `key=`, `pitch_keycenter=`, `lokey=` and `hikey=`. Values may be quoted; `//` line comments are recognized.
- WAV, AIFF, FLAC, OGG, MP3 and M4A samples. Each region must have a sample and a distinct sample root. `key` sets both root and range unless overridden; otherwise root defaults to the middle of the key range (or MIDI 60).
- Key ranges are parsed and included in metadata, but the current engine routes notes to the nearest sample root and cannot enforce SFZ range boundaries. Layers, velocity switching, round robins, envelopes, filters, tuning, loop points, stereo pairing, and SFZ control flow are not interpreted. Unknown opcodes are ignored.

Every source reference must be relative and resolve inside the selected pack. SFZ text is limited to 1 MiB, each recording to 32 MiB, all unique recordings together to 256 MiB, and the pack to 128 regions. Sample assets remain the user's responsibility; this tool does not grant or imply redistribution rights. Use only recordings you are authorized to use.

FluidSynth baking is not included: FluidSynth is not available in the current environment, and this workflow does not install system packages or invoke nondeterministic external synthesis tools.
