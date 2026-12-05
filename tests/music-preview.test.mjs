import assert from 'node:assert/strict';
import test from 'node:test';
import { planPreviewProject, renderPlanPreview } from '../public/music-preview.js';

function plan() {
  return {
    brief: { title: 'A/B preview', duration: 42, bpm: 104, key: 'D' },
    tracks: [
      { id: 'bed', name: 'Harmonic bed', kind: 'midi', instrument: 'sine', gain: .4, notes: [
        { id: 'n1', pitch: 48, start: 0, duration: 4, velocity: .3 },
        { id: 'n2', pitch: 52, start: 35, duration: 2, velocity: .5 },
      ] },
      { id: 'sample-track', name: 'Unsupported timbre', instrument: 'sitar', gain: .8, notes: [
        { id: 'n3', pitch: 70, start: 4, duration: 1, velocity: .7 },
      ], samples: [{ id: 'private-sample-id' }] },
    ],
    samples: [{ id: 'library-sample', name: 'sitar sample' }],
  };
}

test('builds a bounded MIDI-only project for the DAW renderer without mutating the plan', () => {
  const source = plan();
  const before = structuredClone(source);
  const preview = planPreviewProject(source);
  assert.equal(preview.duration, 30);
  assert.equal(preview.tracks.length, 2);
  assert.equal(preview.tracks[0].instrument, 'sine');
  assert.equal(preview.tracks[1].instrument, 'sine', 'unknown provider instruments use the renderer fallback');
  assert.equal(preview.tracks[0].notes.length, 1, 'notes after the 30-second preview boundary are excluded');
  assert.equal(preview.tracks[0].notes[0].pitch, 48);
  assert.equal('samples' in preview, false, 'the preview never reads or sends sample candidates');
  assert.deepEqual(source, before);
});

test('uses the existing Engine render adapter and reports truncated previews', async () => {
  const source = plan();
  let seenProject;
  const engine = { async render(start, end, options) { assert.equal(start, 0); assert.equal(end, 12); seenProject = options.project; return { rendered: true }; } };
  const result = await renderPlanPreview(source, { engine, maxDuration: 12 });
  assert.deepEqual(result.buffer, { rendered: true });
  assert.equal(seenProject.duration, 12);
  assert.equal(result.truncated, true);
});

test('rejects invalid plan and preview limits before creating an audio context', () => {
  assert.throws(() => planPreviewProject(null), /MIDI tracks/);
  assert.throws(() => planPreviewProject(plan(), { maxDuration: 31 }), /between 0 and 30/);
  assert.throws(() => planPreviewProject({ brief: { duration: 0 }, tracks: [] }), /MIDI tracks/);
});
