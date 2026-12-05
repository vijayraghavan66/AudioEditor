# Project Titan rhythm auditions

Project Titan is an eight-bar, 136 BPM, D Phrygian comparison project in CineScore. It contains three independent drum-and-bass directions, six core/layer buses, editable MIDI, an optional motif lane per direction, and an optional CC BY 4.0 thavil+nadaswaram field excerpt on Demo A's separately muted layer bus.

## Directions

- **A — Folk/electronic:** 3+2+3 eighth-cell accents, electronic kick/sub foundation, hand-drum replies, one late pickup before the bar-8 drop.
- **B — Industrial:** shifting 5+5+6 sixteenth accents, half-time snare, verified CC0 metallic transient accents, bass stabs between kicks.
- **C — Kuthu-inspired:** duple kick with a three-over-four percussion response, call-and-response fills and a short pickup into the drop. This is an original groove idea, not a transcription of a named traditional tala.

All three leave bar 7 sparse and return in bar 8. The alternatives share a tempo and key so their grooves can be compared directly. Demo A core is the active audition state; each layer bus and each instrument track is independently editable.

## Sample selection and attribution

The repeating percussion and bass parts use CC0 samples selected from the configured local catalogue. Local sample names, file paths, hashes and acoustic measurements are kept outside the repository.

The optional Indian field excerpt is separately muted and is not represented as an isolated or tempo-locked instrument kit. When using a locally sourced recording, keep its license and attribution with the local media record; do not commit local asset manifests or filesystem paths. Do not use samples whose terms prohibit the intended use.

## Generation and verification

The reusable generator is [create_project_titan.py](../scripts/music_engine/create_project_titan.py). It refuses to overwrite a project with the same title, validates sample licenses and hashes, uploads missing audio by content hash, creates the CineScore project through the revision-safe API, and writes aligned MIDI files. Its patterns are deterministic; no foundation model generated the MIDI or audio.

Run its pattern checks with:

```sh
TITAN_PYTHON=/path/to/python-with-mido node --test tests/project-titan-patterns.test.mjs
```

At generation time, set `SAMPLE_CATALOGUE_ROOT` if the library is outside the checkout and provide `CINESCORE_TITAN_SAMPLE_ROLE_IDS` as a private JSON mapping from the documented sample roles to IDs in that local catalogue. The optional field layer is disabled by default; enable it only with `CINESCORE_TITAN_INDIAN_FIELD_ID` after its local license metadata has been reviewed. Keep those values and any generated manifests out of Git.

Generated WAVs use stereo 48 kHz / 24-bit output. The renderer adds a short tail to the nominal timeline duration. FFmpeg EBU R128 and independent true-peak checks can be used to verify exported renders; project documentation does not include local sample measurements.

These measurements check headroom and signal balance; they do not establish that the grooves feel compelling. The short audios and editable tracks are for user audition. No 60–90 second score is created until the user chooses a core direction.
