# Project Titan rhythm auditions

Project Titan is an eight-bar, 136 BPM, D Phrygian comparison project in CineScore. It contains three independent drum-and-bass directions, six core/layer buses, editable MIDI, an optional motif lane per direction, and an optional CC BY 4.0 thavil+nadaswaram field excerpt on Demo A's separately muted layer bus.

## Directions

- **A — Folk/electronic:** 3+2+3 eighth-cell accents, electronic kick/sub foundation, hand-drum replies, one late pickup before the bar-8 drop.
- **B — Industrial:** shifting 5+5+6 sixteenth accents, half-time snare, verified CC0 metallic transient accents, bass stabs between kicks.
- **C — Kuthu-inspired:** duple kick with a three-over-four percussion response, call-and-response fills and a short pickup into the drop. This is an original groove idea, not a transcription of a named traditional tala.

All three leave bar 7 sparse and return in bar 8. The alternatives share a tempo and key so their grooves can be compared directly. Demo A core is the active audition state; each layer bus and each instrument track is independently editable.

## Sample selection and attribution

The repeating kick, snare, hats, toms, darbuka, sub and midbass samples are CC0 assets selected from the local catalogue and checked against their SHA-256 values. Waveform analysis selected a short-transient kick centered in 60–120 Hz, a snare with a strong early transient, a sub centered mostly below 60 Hz, and a midbass source with harmonics added through CineScore saturation.

The Indian field recording is `Thakil & Nadaswaram during temple Deeparadhana.ogg`, licensed CC BY 4.0. It remains a short, separately muted field excerpt, not an isolated or tempo-locked instrument kit. Credit: **“Thakil & Nadaswaram during temple Deeparadhana.ogg — Vis M”**, [source recording](https://commons.wikimedia.org/wiki/File:Thakil_%26_Nadaswaram_during_temple_Deeparadhana.ogg), CC BY 4.0. The full credit, source path and hash are in the local manifest. No staging, ShareAlike, research-only or license-conflicted recordings were selected.

## Generation and verification

The reusable generator is [create_project_titan.py](/Users/vijay-25589/Projects/FLStudioWebapp_Vijay/scripts/music_engine/create_project_titan.py). It refuses to overwrite a project with the same title, validates sample licenses and hashes, uploads missing audio by content hash, creates the CineScore project through the revision-safe API, and writes aligned MIDI files. Its patterns are deterministic; no foundation model generated the MIDI or audio.

Run its pattern checks with:

```sh
TITAN_PYTHON=/path/to/python-with-mido node --test tests/project-titan-patterns.test.mjs
```

The current WAVs are stereo 48 kHz / 24-bit, 14.162 seconds long (the nominal eight bars are 14.118 seconds; the renderer adds a 44 ms tail). FFmpeg EBU R128 and independent 4× true-peak checks found no clipped samples. Core true peaks are A −2.4 dBTP, B −2.3 dBTP and C −2.6 dBTP; motif-layer versions are A −1.2 dBTP, B −2.2 dBTP and C −1.0 dBTP. Layer-bus gains were reduced after earlier renders approached 0 dBTP.

These measurements check headroom and signal balance; they do not establish that the grooves feel compelling. The short audios and editable tracks are for user audition. No 60–90 second score is created until the user chooses a core direction.
