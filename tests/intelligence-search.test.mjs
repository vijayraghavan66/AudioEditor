import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { indexSampleFiles, iterateSampleFiles, searchSamples } from '../scripts/intelligence/sample-search.mjs';

function toneWav(frequency, duration = 0.08) {
  const rate = 8000, frames = Math.round(duration * rate), buffer = Buffer.alloc(44 + frames * 2);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVE', 8);
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * 2, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) buffer.writeInt16LE(Math.round(0.4 * 32767 * Math.sin(2 * Math.PI * frequency * i / rate)), 44 + i * 2);
  return buffer;
}

test('indexes WAV samples under a configurable root and returns deterministic, relative records', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cinescore-index-'));
  try {
    await mkdir(join(root, 'drums'));
    await writeFile(join(root, 'drums', 'kick.wav'), toneWav(80));
    await writeFile(join(root, 'drums', 'snare.wav'), toneWav(500));
    await writeFile(join(root, 'readme.txt'), 'ignored');
    const options = { root, metadataFor: ({ name }) => ({ instrument: 'drum', family: 'percussion', tags: [name.startsWith('kick') ? 'low' : 'snappy', 'fixture'], arbitrary: 'dropped' }) };
    const first = await indexSampleFiles(options), second = await indexSampleFiles(options);
    assert.deepEqual(first, second);
    assert.equal(first.length, 2);
    assert.deepEqual(first.map(item => item.path), ['drums/kick.wav', 'drums/snare.wav']);
    assert.ok(first[0].features?.spectralCentroidHz > 0);
    assert.match(first[0].sha256, /^[a-f0-9]{64}$/);
    assert.equal(first[0].metadata.arbitrary, undefined);
    assert.ok(!JSON.stringify(first).includes(root));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('supports incremental async iteration and cancellation for persistent indexing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cinescore-iterator-'));
  try {
    await writeFile(join(root, 'a.wav'), toneWav(220));
    await writeFile(join(root, 'b.wav'), toneWav(440));
    const iterator = iterateSampleFiles({ root, includeFeatures: false })[Symbol.asyncIterator]();
    const first = await iterator.next();
    assert.equal(first.done, false);
    assert.equal(first.value.path, 'a.wav');
    const controller = new AbortController(); controller.abort(new Error('stop index'));
    const cancelled = iterateSampleFiles({ root, includeFeatures: false, signal: controller.signal })[Symbol.asyncIterator]();
    await assert.rejects(cancelled.next(), /stop index/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('supports injected extraction and metadata adapters without requiring the private library', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cinescore-injected-'));
  try {
    await writeFile(join(root, 'tape-loop.wav'), 'synthetic');
    const records = await indexSampleFiles({
      root,
      featureExtractor: async path => ({ durationSeconds: 2, injected: path.endsWith('.wav') }),
      metadataFor: () => ({ description: 'warm analog synth loop', category: 'texture', loop: true, tags: ['analog', 'warm'] }),
    });
    assert.equal(records[0].features.injected, true);
    assert.deepEqual(records[0].metadata.tags, ['analog', 'warm']);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('skips symlinks and hidden directories, and contains malformed-file failures per item', async () => {
  const root = await mkdtemp(join(tmpdir(), 'cinescore-safe-index-'));
  const outside = await mkdtemp(join(tmpdir(), 'cinescore-outside-'));
  try {
    await mkdir(join(root, '.hidden'));
    await writeFile(join(root, '.hidden', 'hidden.wav'), toneWav(250));
    await writeFile(join(root, 'broken.wav'), 'not wav');
    await writeFile(join(outside, 'secret.wav'), toneWav(250));
    await symlink(join(outside, 'secret.wav'), join(root, 'linked.wav'));
    const records = await indexSampleFiles({ root });
    assert.deepEqual(records.map(item => item.path), ['broken.wav']);
    assert.match(records[0].featureError, /RIFF\/WAVE/);
  } finally {
    await rm(root, { recursive: true, force: true }); await rm(outside, { recursive: true, force: true });
  }
});

test('ranks semantic tags and acoustic similarity, applies exact context filters, and breaks ties by path', () => {
  const items = [
    { id: '2', path: 'z/kick-high.wav', name: 'kick-high.wav', metadata: { instrument: 'kick', family: 'drum', tags: ['punchy', 'low'] }, features: { durationSeconds: 0.2, rms: 0.6, peak: 0.8, zeroCrossingRate: 0.2, spectralCentroidHz: 600, spectralRolloff85Hz: 1000, estimatedTempoBpm: 120 } },
    { id: '1', path: 'a/kick-low.wav', name: 'kick-low.wav', metadata: { instrument: 'kick', family: 'drum', tags: ['deep', 'low'] }, features: { durationSeconds: 0.2, rms: 0.5, peak: 0.7, zeroCrossingRate: 0.1, spectralCentroidHz: 350, spectralRolloff85Hz: 700, estimatedTempoBpm: 120 } },
    { id: '3', path: 'b/snare.wav', name: 'snare.wav', metadata: { instrument: 'snare', family: 'drum', tags: ['bright'] }, features: { durationSeconds: 0.15, rms: 0.4, peak: 0.9, zeroCrossingRate: 0.4, spectralCentroidHz: 3000, spectralRolloff85Hz: 6000, estimatedTempoBpm: 120 } },
  ];
  const ranked = searchSamples(items, { text: 'deep kick', features: items[1].features, limit: 2 });
  assert.deepEqual(ranked.map(item => item.path), ['a/kick-low.wav', 'z/kick-high.wav']);
  assert.equal(ranked[0].match.acoustic, 1);
  assert.deepEqual(searchSamples(items, { text: 'snare percussion', filters: { instrument: 'snare' } }).map(item => item.id), ['3']);
  assert.deepEqual(searchSamples(items, { filters: { tags: ['low'], minDuration: 0.18, maxDuration: 0.2 } }).map(item => item.path), ['a/kick-low.wav', 'z/kick-high.wav']);
  assert.deepEqual(searchSamples(items, { text: 'nothing matches' }), []);
});

test('uses stable path ordering for score ties and bounds result counts', () => {
  const items = ['z.wav', 'a.wav'].map(path => ({ id: path, path, name: path, metadata: {}, features: null }));
  assert.deepEqual(searchSamples(items, { limit: 1 }).map(item => item.path), ['a.wav']);
  assert.equal(searchSamples(items, { limit: 10000 }).length, 2);
});
