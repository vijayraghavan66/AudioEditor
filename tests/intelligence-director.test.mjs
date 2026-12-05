import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRODUCTION_PROFILES, createCompositionPlan, evaluateComposition,
  learnProductionPreferences, planToOperations, runEvaluationLoop, validateSceneBrief,
} from '../scripts/intelligence/music-director.mjs';

const baseBrief = {
  title: 'Vault reveal', description: 'A quiet approach rising into a heavy reveal',
  duration: 12, bpm: 96, key: 'D', scale: 'phrygian',
  tension: [{ time: 0, level: 0.1 }, { time: 7, level: 0.45 }, { time: 12, level: 1 }],
  cuePoints: [{ name: 'Door opens', time: 9.5 }],
};

test('validates bounded, ordered, complete scene briefs', () => {
  assert.equal(validateSceneBrief(baseBrief).duration, 12);
  assert.equal(validateSceneBrief({ duration: 1 }).bpm, 96);
  assert.throws(() => validateSceneBrief({ ...baseBrief, bpm: 0 }), /bpm/);
  assert.throws(() => validateSceneBrief({ ...baseBrief, tension: [{ time: 0, level: 0 }, { time: 11, level: 1 }] }), /end at scene duration/);
  assert.throws(() => validateSceneBrief({ ...baseBrief, tension: [{ time: 0, level: 0 }, { time: 8, level: 0.5 }, { time: 7, level: 1 }, { time: 12, level: 1 }] }), /ordered/);
  assert.throws(() => validateSceneBrief({ ...baseBrief, key: 'H' }), /Unsupported key/);
  assert.throws(() => validateSceneBrief({ ...baseBrief, scale: 'enigmatic' }), /Unsupported scale/);
});

test('built-in production profiles are hardware and provider independent', () => {
  assert.deepEqual(Object.keys(PRODUCTION_PROFILES).sort(), ['cinematic-reveal', 'dark-minimal', 'hybrid-action']);
  for (const profile of Object.values(PRODUCTION_PROFILES)) {
    assert.ok(profile.tempo >= 20 && profile.tempo <= 300);
    assert.ok(Object.values(profile.instruments).every(name => ['sine', 'triangle', 'square', 'sawtooth'].includes(name)));
  }
});

test('learns only explicit structured preferences and bounds every update', () => {
  assert.deepEqual(learnProductionPreferences({ density: 0.5, velocityScale: 1 }, { density: 'more', intensity: 'less' }), {
    density: 0.58, velocityScale: 0.92,
    learned: [
      { preference: 'density', direction: 'up', source: 'explicit-human-feedback' },
      { preference: 'intensity', direction: 'down', source: 'explicit-human-feedback' },
    ],
  });
  const bounded = learnProductionPreferences({ density: 1.5, velocityScale: 0.25 }, { density: 'more', intensity: 'less' });
  assert.equal(bounded.density, 1.5);
  assert.equal(bounded.velocityScale, 0.25);
  assert.deepEqual(learnProductionPreferences({}, { comment: 'more bass please' }).learned, []);
});

test('creates deterministic editable MIDI plan and uses injected sample retrieval', async () => {
  let retrievalArgs;
  const options = {
    seed: 17,
    sampleSearch: async args => {
      retrievalArgs = args;
      return [{ id: 'synthetic:impact-01', name: 'Synthetic impact', score: 0.88, role: 'impact', tags: ['impact', 'cinematic'], bpm: 96, key: 'D' }];
    },
  };
  const first = await createCompositionPlan(baseBrief, options);
  const second = await createCompositionPlan(baseBrief, options);
  assert.deepEqual(first, second);
  assert.equal(first.tracks.length, 3);
  assert.ok(first.tracks.every(track => track.kind === 'midi' && track.notes.length > 0));
  assert.ok(first.tracks.flatMap(track => track.notes).every(note => note.start + note.duration <= baseBrief.duration + 0.001));
  assert.equal(first.samples[0].id, 'synthetic:impact-01');
  assert.equal(first.samples[0].compatibility.keyMatch, true);
  assert.equal(first.samples[0].compatibility.tempoRatio, 1);
  assert.deepEqual(retrievalArgs.tags, [...PRODUCTION_PROFILES['cinematic-reveal'].sampleTags]);
  assert.equal(first.cuePoints[0].name, 'Door opens');
});

test('makes a peak cue when no cue points are provided', async () => {
  const plan = await createCompositionPlan({ ...baseBrief, cuePoints: [] }, { seed: 1 });
  assert.deepEqual(plan.cuePoints, [{ name: 'Peak tension', time: 12 }]);
});

test('allows injected symbolic generation while validating provider notes', async () => {
  const plan = await createCompositionPlan(baseBrief, {
    symbolicProvider: async () => [{ role: 'motif', notes: [{ pitch: 62, start: 2, duration: 0.5, velocity: 0.7 }] }],
  });
  assert.deepEqual(plan.tracks.find(track => track.role === 'motif').notes.map(({ pitch, start }) => ({ pitch, start })), [{ pitch: 62, start: 2 }]);
  await assert.rejects(() => createCompositionPlan(baseBrief, {
    symbolicProvider: async () => [{ role: 'motif', notes: [{ pitch: 128, start: 2, duration: 0.5 }] }],
  }), /invalid pitch/);
});

test('converts a plan to bounded revision-safe apply_edits operations', async () => {
  const plan = await createCompositionPlan(baseBrief, { seed: 4 });
  const operations = planToOperations(plan);
  assert.equal(operations[0].op, 'set_session');
  assert.deepEqual(operations.slice(1, 4).map(operation => operation.op), ['add_track', 'mix_track', 'add_note']);
  assert.ok(operations.every(operation => operation.op !== 'remove_note' && operation.op !== 'remove_clip'));
  assert.ok(operations.some(operation => operation.op === 'add_cue' && operation.name === 'Door opens'));
  assert.throws(() => planToOperations({ ...plan, tracks: Array.from({ length: 100 }, (_, index) => ({
    ...plan.tracks[0], id: `t${index}`, notes: Array.from({ length: 6 }, (_, note) => ({ ...plan.tracks[0].notes[0], id: `n${index}-${note}` })),
  })) }), /at most 512/);
});

test('reports objective issues without asserting subjective audio quality', async () => {
  const plan = await createCompositionPlan(baseBrief);
  const evaluated = evaluateComposition(plan, { peakDbfs: -0.2, silenceRatio: 0.3, detectedBpm: 120, integratedLufs: -17 }, { feedback: 'Bring the reveal hit forward' });
  assert.equal(evaluated.evaluation.status, 'needs-review');
  assert.deepEqual(evaluated.evaluation.findings.map(item => item.code), ['peak_high', 'silence_gaps', 'tempo_mismatch', 'human_feedback']);
  const clean = evaluateComposition(plan, { peakDbfs: -2, silenceRatio: 0.05, detectedBpm: 96, integratedLufs: -18 });
  assert.equal(clean.evaluation.status, 'measured-within-heuristics');
});

test('runs a bounded evaluation loop with injected synthetic measurements', async () => {
  const plan = await createCompositionPlan(baseBrief);
  const calls = [];
  const refinements = [];
  const result = await runEvaluationLoop(plan, {
    maxIterations: 3,
    refine: async ({ plan: candidate, findings, iteration }) => {
      refinements.push({ findings: findings.map(item => item.code), iteration });
      return { ...candidate, tracks: candidate.tracks.map(track => ({ ...track, gain: track.gain * 0.8 })) };
    },
    measure: async (_candidate, iteration) => {
      calls.push(iteration);
      return iteration === 1
        ? { peakDbfs: 0.1, silenceRatio: 0.3, detectedBpm: 124 }
        : { peakDbfs: -1.5, silenceRatio: 0.05, detectedBpm: 96, integratedLufs: -18 };
    },
  });
  assert.deepEqual(calls, [1, 2]);
  assert.deepEqual(refinements, [{ findings: ['peak_high', 'silence_gaps', 'tempo_mismatch'], iteration: 1 }]);
  assert.equal(result.evaluation.passes.length, 2);
  assert.equal(result.evaluation.status, 'measured-within-heuristics');
  const withoutRefinement = await runEvaluationLoop(plan, { measure: async () => ({ peakDbfs: 0, silenceRatio: 0.3 }), maxIterations: 3 });
  assert.equal(withoutRefinement.evaluation.passes.length, 1);
  await assert.rejects(() => runEvaluationLoop(plan, { measure: async () => ({}) , maxIterations: 9 }), /1 to 8/);
});
