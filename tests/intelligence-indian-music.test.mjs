import test from 'node:test';
import assert from 'node:assert/strict';
import { createRagaAwareMotif, INDIAN_RAGAS, INDIAN_TALAS, validateIndianMusicRequest } from '../scripts/intelligence/indian-music.mjs';
import { createCompositionPlan, planToOperations, validateSceneBrief } from '../scripts/intelligence/music-director.mjs';

test('curated raga and tala starter records carry provenance, confidence, and limitations', () => {
  assert.deepEqual(INDIAN_RAGAS.bhupali.notes.map(note => note.semitone), [0, 2, 4, 7, 9]);
  assert.deepEqual(INDIAN_TALAS.teentaal.vibhag, [4, 4, 4, 4]);
  assert.equal(INDIAN_TALAS.teentaal.matras, 16);
  for (const item of [...Object.values(INDIAN_RAGAS), ...Object.values(INDIAN_TALAS)]) {
    assert.ok(item.provenance.length > 10);
    assert.ok(item.confidence > 0 && item.confidence <= 1);
    assert.ok(item.limitations.length > 0);
  }
});

test('validates system, raga, tala, and enharmonic tonic with explicit cross-system errors', () => {
  const context = validateIndianMusicRequest({ system: 'carnatic', raga: 'mohanam', tala: 'adi', tonic: 'F♯' });
  assert.equal(context.tonic.name, 'F#');
  assert.equal(context.tonic.pitchClass, 6);
  assert.throws(() => validateIndianMusicRequest({ system: 'hindustani', raga: 'mohanam', tala: 'teentaal' }), /belongs to the carnatic/);
  assert.throws(() => validateIndianMusicRequest({ system: 'hindustani', raga: 'bhupali', tala: 'adi' }), /belongs to the carnatic/);
  assert.throws(() => validateIndianMusicRequest({ system: 'hindustani', raga: 'unknown', tala: 'teentaal' }), /Unsupported.*raga/);
  assert.throws(() => validateIndianMusicRequest({ system: 'hindustani', raga: 'bhupali', tala: 'teentaal', tonic: 'H' }), /Unsupported.*tonic/);
});

test('generates repeatable raga-constrained notes on a tala subdivision grid and marks sam', () => {
  const indianMusic = validateIndianMusicRequest({ system: 'hindustani', raga: 'bhupali', tala: 'teentaal', tonic: 'D' });
  const options = { duration: 22, bpm: 120, indianMusic, seed: 45 };
  const first = createRagaAwareMotif(options), second = createRagaAwareMotif(options);
  assert.deepEqual(first, second);
  assert.equal(first.meter.cycleSeconds, 8);
  assert.equal(first.meter.matras, 16);
  assert.deepEqual(first.meter.vibhag, [4, 4, 4, 4]);
  assert.ok(first.notes.some(note => note.sam && note.start === 0));
  const allowed = new Set(first.constraints.allowedPitchClasses);
  assert.ok(allowed.has(2), 'the default tonic MIDI register follows the declared D tonic');
  for (const note of first.notes) {
    assert.ok(allowed.has(note.pitch % 12), `${note.swara} pitch ${note.pitch} stays within Bhupali's starter swara set`);
    assert.ok(Math.abs(note.start / 0.25 - Math.round(note.start / 0.25)) < 0.001, 'note starts align to eighth-matra grid at 120 BPM');
    assert.ok(note.start + note.duration <= options.duration + 0.001);
  }
});

test('integrates optional Indian context into a structured editable scene plan', async () => {
  const brief = { title: 'Temple reveal', duration: 10, bpm: 96, key: 'C', scale: 'minor', indianMusic: { system: 'hindustani', raga: 'bhairavi', tala: 'dadra', tonic: 'D' } };
  assert.equal(validateSceneBrief(brief).key, 'D', 'the explicit tonic controls pitch mapping');
  let sampleArgs;
  const plan = await createCompositionPlan(brief, { seed: 6, sampleSearch: async args => { sampleArgs = args; return []; } });
  const motif = plan.tracks.find(track => track.role === 'motif');
  const allowed = new Set(motif.musicalConstraints.allowedPitchClasses);
  assert.ok(motif.notes.length > 0);
  assert.ok(motif.notes.every(note => allowed.has(note.pitch % 12) && note.raga === 'bhairavi'));
  assert.equal(plan.musicContext.tala.matras, 6);
  assert.equal(plan.musicContext.raga.id, 'bhairavi');
  assert.ok(plan.musicContext.instrumentHints.some(item => item.id === 'tabla'));
  assert.ok(sampleArgs.indianMusic.instrumentHints.some(item => item.id === 'tanpura'));
  assert.ok(plan.musicContext.limitations.some(text => text.includes('gamaka')));
  assert.equal(sampleArgs.indianMusic.raga, 'bhairavi');
  assert.ok(plan.decisions.some(text => text.includes('Bhairavi')));
  assert.ok(planToOperations(plan).some(operation => operation.op === 'add_note'));
});

test('constrains injected symbolic notes by chosen raga and subdivision', async () => {
  const brief = { duration: 4, bpm: 120, indianMusic: { system: 'carnatic', raga: 'mohanam', tala: 'adi', tonic: 'C' } };
  await assert.rejects(() => createCompositionPlan(brief, { symbolicProvider: async () => [{ role: 'motif', notes: [{ pitch: 61, start: 0, duration: 0.25 }] }] }), /outside the selected raga/);
  await assert.rejects(() => createCompositionPlan(brief, { symbolicProvider: async () => [{ role: 'motif', notes: [{ pitch: 60, start: 0.1, duration: 0.25 }] }] }), /not aligned to the tala subdivision/);
  const accepted = await createCompositionPlan(brief, { symbolicProvider: async () => [{ role: 'motif', notes: [{ pitch: 67, start: 0.25, duration: 0.25 }] }] });
  assert.equal(accepted.tracks.find(track => track.role === 'motif').notes[0].pitch, 67);
});
