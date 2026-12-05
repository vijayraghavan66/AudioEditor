import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GENERAL_MIDI_PROGRAMS, inferInstrumentMetadata, mapMidiNote, mapMidiProgram,
  parseSfzInstrumentMetadata, rankCompatibleSamples, scoreInstrumentCompatibility,
} from '../scripts/intelligence/instrument-mapping.mjs';

test('maps all 128 zero-based General MIDI programs and rejects invalid values', () => {
  assert.equal(GENERAL_MIDI_PROGRAMS.length, 128);
  assert.equal(mapMidiProgram(0).name, 'Acoustic Grand Piano');
  assert.equal(mapMidiProgram(33).family, 'Bass');
  assert.equal(mapMidiProgram(40).name, 'Violin');
  assert.equal(mapMidiProgram(118).name, 'Synth Drum');
  assert.equal(mapMidiProgram(128), null);
  assert.equal(mapMidiProgram(-1), null);
});

test('maps MIDI pitch and instrument metadata', () => {
  assert.deepEqual(mapMidiNote(60), { pitch: 60, pitchClass: 'C', octave: 4 });
  assert.equal(mapMidiNote(69, { program: 40 }).instrument.name, 'Violin');
  assert.equal(mapMidiNote(128), null);
});

test('infers role, family and register from catalog labels', () => {
  const meta = inferInstrumentMetadata({ name: 'Low 808 sub bass', tags: ['dark', 'cinematic'] });
  assert.equal(meta.family, 'Bass');
  assert.ok(meta.roles.includes('bass'));
  assert.deepEqual(meta.pitchRange, [28, 60]);
  assert.deepEqual(meta.tags, ['dark', 'cinematic']);
});

test('compatibility score explains the dimensions and weights matching context', () => {
  const target = {
    program: 40, roles: ['lead'], pitchRange: [60, 80], articulation: 'sustain',
    key: 'Db', scale: 'minor', genre: 'cinematic', scene: 'reveal',
  };
  const match = {
    id: 'violin-a', program: 40, roles: ['lead'], pitchRange: [55, 85], articulation: 'sustain',
    key: 'C#', scale: 'minor', genre: 'cinematic', scene: 'reveal',
  };
  const mismatch = {
    id: 'bass-b', program: 38, roles: ['bass'], pitchRange: [30, 50], articulation: 'pluck',
    key: 'G', scale: 'major', genre: 'ambient', scene: 'calm',
  };
  const good = scoreInstrumentCompatibility({ target, candidate: match });
  const bad = scoreInstrumentCompatibility({ target, candidate: mismatch });
  assert.ok(good.score > bad.score);
  assert.equal(good.components.instrument.score, 1);
  assert.equal(good.components.key.score, 1);
  assert.ok(good.confidence > 0.9);
  assert.ok(good.reasons.some(reason => reason.includes('GM match')));
});

test('sparse and unknown candidate metadata remains usable with a neutral fallback', () => {
  const result = scoreInstrumentCompatibility({ target: { family: 'Strings' }, candidate: { id: 'unknown' } });
  assert.equal(result.score, 0.35);
  assert.equal(result.confidence, 0);
  assert.match(result.reasons[0], /Insufficient metadata/);
});

test('rankings use compatibility and deterministic id tie-breaking', () => {
  const ranked = rankCompatibleSamples({
    target: { family: 'Percussive', role: 'rhythm', scene: 'action' },
    candidates: [
      { id: 'b', name: 'Impact Drum', family: 'Percussive', role: 'rhythm', scene: 'action' },
      { id: 'z', family: 'Strings', role: 'lead' },
      { id: 'a', name: 'Percussion', family: 'Percussive', role: 'rhythm', scene: 'action' },
    ],
    limit: 2,
  });
  assert.deepEqual(ranked.map(item => item.candidate.id), ['a', 'b']);
  assert.ok(ranked[0].score > scoreInstrumentCompatibility({ target: { family: 'Percussive' }, candidate: { family: 'Strings' } }).score);
  assert.ok(ranked[0].components.role.reason.includes('overlaps'));
});

test('parses restricted SFZ region ranges and inheritance without loading sample files', () => {
  const sfz = '<global> lovel=12 hivel=110\n<group> lokey=48 hikey=72\n<region> sample="samples/low C.wav" pitch_keycenter=60\n<region> sample=high.wav key=67';
  const regions = parseSfzInstrumentMetadata(sfz);
  assert.deepEqual(regions, [
    { index: 0, sample: 'samples/low C.wav', root: 60, pitchRange: [48, 72], velocityRange: [12, 110], sequence: null, metadataOnly: true },
    { index: 1, sample: 'high.wav', root: 67, pitchRange: [48, 72], velocityRange: [12, 110], sequence: null, metadataOnly: true },
  ]);
  assert.throws(() => parseSfzInstrumentMetadata('<region> sample=x.wav', { maxBytes: 2 }), /exceeds/);
  assert.throws(() => parseSfzInstrumentMetadata('<region> sample=a\n<region> sample=b', { maxRegions: 1 }), /regions/);
});
