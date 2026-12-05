import assert from 'node:assert/strict';
import test from 'node:test';
import { parseIndianMusicContext, sceneFromPrompt } from '../public/music-director.js';

test('Music Director turns a scene prompt into a bounded deterministic brief', () => {
  const brief = sceneFromPrompt('Dark villain reveal, 96 BPM, D minor, 12 seconds with phrygian impact', {
    bpm: 110, key: 'A minor', duration: 24,
  });
  assert.equal(brief.title, 'Dark villain reveal, 96 BPM, D minor, 12 seconds with phrygian impact');
  assert.equal(brief.bpm, 96);
  assert.equal(brief.key, 'D minor');
  assert.equal(brief.duration, 12);
  assert.equal(brief.scale, 'phrygian');
  assert.deepEqual(brief.tensionPoints, [0.76, 0.88]);
});

test('Music Director uses session defaults and clamps requests to supported ranges', () => {
  const defaults = sceneFromPrompt('slow, restrained texture', { bpm: 74, key: 'F minor', duration: 21 });
  assert.equal(defaults.bpm, 74);
  assert.equal(defaults.key, 'F minor');
  assert.equal(defaults.duration, 21);

  const bounded = sceneFromPrompt('Extremely long 9999 seconds at 999 BPM', {});
  assert.equal(bounded.duration, 600);
  assert.equal(bounded.bpm, 240);
});

test('passes explicit supported Indian raga, tala, tonic, and system into the plan brief', () => {
  const brief = sceneFromPrompt('Carnatic score with raga Mohanam, tala Adi, tonic F#, 12 seconds', {});
  assert.deepEqual(brief.indianMusic, { system: 'carnatic', raga: 'mohanam', tala: 'adi', tonic: 'F#' });
  assert.deepEqual(parseIndianMusicContext('Hindustani raga Bhoopali, tala Tintal, tonic D'), {
    system: 'hindustani', raga: 'bhupali', tala: 'teentaal', tonic: 'D',
  });
});

test('does not infer unsupported, partial, or mismatched Indian contexts', () => {
  assert.equal(parseIndianMusicContext('Raga Yaman for the scene'), null);
  assert.equal(parseIndianMusicContext('Raga Unknown, tala Teentaal'), null);
  assert.equal(parseIndianMusicContext('Raga Mohanam, tala Teentaal'), null);
  assert.equal(parseIndianMusicContext('Carnatic raga Yaman, tala Adi'), null);
  assert.equal(sceneFromPrompt('A bright cue with tabla and sitar', {}).indianMusic, undefined);
});
