import assert from 'node:assert/strict';
import test from 'node:test';
import { describeProposalOperation, parseIndianMusicContext, sceneFromPrompt } from '../public/music-director.js';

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

test('renders proposed timeline edits as readable actions with track names and musical timing', () => {
  const trackNames = new Map([['track-1', 'Low Strings']]);
  assert.deepEqual(describeProposalOperation({ op: 'set_session', bpm: 96, key: 'D minor', duration: 12 }), {
    title: 'Set session', detail: '96 BPM · D minor · 12 s',
  });
  assert.deepEqual(describeProposalOperation({ op: 'add_track', kind: 'midi', name: 'Impact', instrument: 'sawtooth' }), {
    title: 'Add MIDI track: Impact', detail: 'Instrument: sawtooth',
  });
  assert.deepEqual(describeProposalOperation({ op: 'add_note', track: 'track-1', pitch: 43, start: 1.25, duration: 0.5, velocity: 0.7 }, trackNames), {
    title: 'Add G2 · MIDI 43 note', detail: 'Low Strings · 1.25 s · 0.50 s · velocity 70%',
  });
  assert.equal(describeProposalOperation({ op: 'add_note', pitch: 60 }).title, 'Add C4 · MIDI 60 note');
  assert.deepEqual(describeProposalOperation({ op: 'add_cue', name: 'Reveal', time: 8 }), {
    title: 'Add cue: Reveal', detail: 'At 8.00 s',
  });
});
