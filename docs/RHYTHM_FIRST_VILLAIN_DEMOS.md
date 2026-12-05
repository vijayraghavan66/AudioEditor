# Rhythm-first villain reveal demos

## Production direction

The previous ACE-Step layer pass is retained for comparison, but it is not the production method for these demos. In particular, the old renderer scaled sample layers to roughly −8 dB RMS below ACE-Step and hard-coded percussion at 96 BPM. The three current demos are built around local CC0 drum and bass samples, sequenced first as editable MIDI in CineScore at 132 BPM. ACE-Step was not used to compose or mix these renders.

The project is `Villain Reveal — Rhythm-First 30s` (project ID `ba1b9bd3105d54b271544134e5cd0518`). It has 24 independent lanes: kick, snare, hats, toms/percussion, sub, distorted midbass, hook, and cinematic hits for each of three alternatives. MIDI notes and sample assignments remain editable. Six core/layer buses provide exclusive demo auditioning; Demo C full is the current active audition state.

## Alternatives

| Demo | Rhythmic identity | Core groove |
|---|---|---|
| A | syncopated distorted villain groove | 3+3+2 grouping; kicks and snares answer each other; a brief break opens the final drop |
| B | forceful world-percussion and brass accents | 2+3+3 grouping; darbuka/tom answers, syncopated bass, short rolls |
| C | industrial half-time menace | 5+3 grouping; tom/metal accents, sparse breakdown, heavy downbeat return |

The library did not contain verified thavil, parai, or urumi samples. Demo B therefore uses recorded darbuka/frame-drum sounds and is labelled accordingly.

## Assets and provenance

The sample catalogue is checked by stable ID, SHA-256 and license before project creation. The selected drum, bass and effect samples are recorded in the ignored local `projects/villain-original/rhythm_first/production_manifest.json`; all verified instrument assignments are CC0. Model weights and audio are not committed to Git. MIDI deliverables and 48 kHz stereo PCM24 preview mixes are kept under the same ignored `projects/` folder.

Reusable entry point:

```sh
python scripts/music_engine/create_rhythm_first_project.py --skip-project
```

`--skip-project` regenerates MIDI and provenance without creating or changing a CineScore project. Normal creation refuses an existing project with the same name. It should only be run when creating a new, distinct audition workspace.

## Mix and measurement notes

The sub is low-passed at 90 Hz, the midbass is filtered from 90–750 Hz and kick-triggered ducking is applied to both bass lanes. The 8-bar core begins with drums and bass only; hook and cinematic hits enter later. Final-bar velocity thinning and event-local drop-entry trims protect the hottest stacked transients without changing the master level.

Current full previews are in `projects/villain-original/rhythm_first/exports/` and the aligned full-stem archives sit beside them. Demo A was refreshed at revision 56 after the localized repeated-hit trim; B and C were rendered at revisions 52–53. The project audition state was restored afterwards at revision 57. FFmpeg EBU R128 measurements:

| Demo | Integrated loudness | LRA | True peak | Clipped samples |
|---|---:|---:|---:|---:|
| A | −15.6 LUFS | 2.1 LU | −1.2 dBTP | 0 |
| B | −15.6 LUFS | 1.7 LU | −1.9 dBTP | 0 |
| C | −16.2 LUFS | 3.9 LU | −1.6 dBTP | 0 |

Fresh full-stem checks show the kick concentrated around 60–120 Hz (about 94% of its band energy) and sub concentrated below 60 Hz (about 64–66%, with 5% in the kick band). Midbass still overlaps the kick band (about 74%); brief kick-triggered ducking keeps its post-kick window roughly 9 dB below the kick. These are useful mix diagnostics, not proof that the low end feels right on every playback system. Demo A received additional event-local trimming after its repeated earlier drop stack proved louder than the final-bar hit.

These are signal checks, not a score for musical quality. Transient peaks and low-frequency overlap must also be judged from the current stem archive; do not infer that a mix sounds compelling from loudness or peak numbers. The 8-bar core WAVs remain available separately, so drums and bass can be auditioned before the later melodic/cinematic layers.

## Approval gate

These are 30-second comparison arrangements built from the requested 8-bar groove concepts. The user should choose a groove before any 90-second expansion. Keep the three directions in this comparison project and preserve all existing CineScore projects.
