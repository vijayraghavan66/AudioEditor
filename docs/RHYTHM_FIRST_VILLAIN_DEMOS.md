# Rhythm-first composition workflow

## Production direction

CineScore's rhythm-first workflow builds editable MIDI and sample assignments in the project timeline. The deterministic pattern generator is a starting point for auditioning; it does not substitute for listening, and no particular render is treated as approved by the software.

## Pattern variations

The generator can create separate rhythmic directions with distinct subdivision groupings, percussion roles, bass patterns and transition fills. Keep alternatives in separate lanes or project copies so the producer can compare their core grooves before adding hooks and cinematic layers. Pattern code should remain reproducible and expose tempo, seed and local sample-role configuration as inputs.

## Local sample configuration

Sample catalogue roots and role-to-ID mappings are supplied at runtime. Configure `SAMPLE_CATALOGUE_ROOT` and `CINESCORE_RHYTHM_SAMPLE_ROLE_IDS` for the local catalogue before creating a project. The generator validates the local sample metadata and license before upload. Keep catalogue IDs, manifests, recordings, rendered audio and project identifiers in local ignored storage; do not add them to Git.

Reusable entry point:

```sh
python scripts/music_engine/create_rhythm_first_project.py --skip-project
```

`--skip-project` regenerates the MIDI and local validation output without creating a CineScore project. Normal creation refuses an existing project with the same name. Use it only when creating a new audition workspace.

## Mix and evaluation

Keep bass filtering, sidechain amounts, lane gains and sample assignments editable. Render the rhythm section on its own before auditioning later layers. Use loudness, true-peak and transient measurements to catch technical issues, then review the groove by listening; numerical checks do not score musical quality.

## Approval gate

Treat each generated pattern as a proposal. Compare the core directions, inspect their MIDI and timeline placement, and get the producer's choice before extending an arrangement or replacing an existing project. Preserve project copies and use revision-safe edits.
