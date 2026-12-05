import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTrackSampleZones, recommendTrackSampleMappings } from '../scripts/intelligence/track-sample-mapping.mjs';

const hash = char => char.repeat(64);
const tracks = [
  { id: 'bass-1', name: 'Low cinematic bass', midiProgram: 38, role: 'bass', notes: [{ pitch: 36 }, { pitch: 43, articulation: 'pluck' }] },
  { id: 'perc-1', name: 'Thavil rhythm', family: 'Percussive', role: 'rhythm', notes: [{ pitch: 42 }, { pitch: 48 }] },
];
const candidates = [
  { contentId: hash('a'), name: '808 Sub Bass', family: 'Bass', roles: ['bass', 'foundation'], pitchRange: [28, 60], articulations: ['pluck'], rootPitch: 36 },
  { contentId: hash('b'), name: 'Thavil Hit', family: 'Percussive', roles: ['rhythm', 'accent'], pitchRange: [36, 60], articulations: ['one-shot'] },
  { contentId: hash('c'), name: 'Soft Violin Sustain', family: 'Strings', roles: ['lead'], pitchRange: [55, 84], articulations: ['sustain'] },
];

test('ranks track-specific samples deterministically from GM role, notes and articulations', () => {
  const first = recommendTrackSampleMappings({ tracks, candidates });
  const second = recommendTrackSampleMappings({ tracks, candidates });
  assert.deepEqual(first, second);
  assert.equal(first[0].suggestedContentId, hash('a'));
  assert.equal(first[1].suggestedContentId, hash('b'));
  assert.deepEqual(first[0].recommendations[0].compatibleArticulations, ['pluck']);
  assert.equal(first[0].recommendations[0].requiresImport, true);
});

test('emits usable zones only for registered selected sample assets', () => {
  const assetId = hash('d');
  const recommendation = recommendTrackSampleMappings({ tracks, candidates: [{ ...candidates[0], assetId }] })[0];
  assert.equal(recommendation.recommendations[0].assetId, assetId);
  assert.deepEqual(recommendation.recommendations[0].zone.keyRange, [28, 60]);
  assert.deepEqual(buildTrackSampleZones({ tracks, selections: [{ trackId: 'bass-1', assetId, articulation: 'pluck' }] }), [
    { trackId: 'bass-1', zone: { asset: assetId, pitch: 43, keyRange: [36, 43], velocityRange: [0, 127], articulation: 'pluck' } },
  ]);
});

test('rejects invalid catalogue records and unsafe zone selections', () => {
  const result = recommendTrackSampleMappings({ tracks: [tracks[0]], candidates: [{ id: '../bad', name: 'Bass' }] });
  assert.equal(result[0].recommendations.length, 0);
  assert.throws(() => buildTrackSampleZones({ tracks, selections: [{ trackId: 'bass-1', assetId: '../../private.wav' }] }), /registered sample assetId/);
  assert.throws(() => recommendTrackSampleMappings({ tracks: Array(129).fill(tracks[0]) }), /bounded array/);
});
