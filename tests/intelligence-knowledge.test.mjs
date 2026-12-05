import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createKnowledgeStore } from '../scripts/intelligence/knowledge-store.mjs';

const hashes = {
  kick: 'a'.repeat(64),
  bass: 'b'.repeat(64),
  pad: 'c'.repeat(64),
};

test('migrates a fresh database and records synthetic sample metadata idempotently', () => {
  const store = createKnowledgeStore({ dbPath: ':memory:' });
  try {
    assert.equal(store.schemaVersion, 2);
    assert.equal(store.db.prepare('SELECT MAX(version) AS version FROM intelligence_schema_migrations').get().version, 2);
    const kick = {
      id: hashes.kick, sha256: hashes.kick, sourcePath: 'fixtures/kick-96.wav', name: 'Kick 96', mediaType: 'audio/wav',
      fileSize: 14444, sourceMtimeMs: 1234, durationSeconds: 1.25, sampleRate: 48000, channels: 1,
      features: { rms: 0.21, peak: 0.9, crestFactor: 4.28, zeroCrossingRate: 0.08, spectralCentroidHz: 1780,
        spectralRolloffHz: 6400, tempoBpm: 96, keyName: 'D', mode: 'minor', frameCount: 60000 },
      tags: ['drum', 'kick', 'cinematic'],
    };
    store.upsertSample(kick);
    store.upsertSample({ ...kick, name: 'Kick 96 Updated' });
    const actual = store.getSample(hashes.kick);
    assert.equal(actual.name, 'Kick 96 Updated');
    assert.equal(actual.sourcePath, 'fixtures/kick-96.wav');
    assert.equal(actual.features.tempoBpm, 96);
    assert.equal(actual.sourceMtimeMs, 1234);
    assert.equal(store.sourceIsCurrent({ id:hashes.kick, sourcePath:'fixtures/kick-96.wav', fileSize:14444, sourceMtimeMs:1234 }), true);
    assert.equal(store.sourceIsCurrent({ id:hashes.kick, sourcePath:'fixtures/kick-96.wav', fileSize:14445, sourceMtimeMs:1234 }), false);
    assert.deepEqual(actual.tags, ['cinematic', 'drum', 'kick']);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM sample_asset').get().count, 1);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM sample_feature').get().count, 1);
    assert.ok(store.db.prepare('PRAGMA index_list(sample_asset)').all().some(index => index.name === 'sample_asset_name_idx'));
  } finally { store.close(); }
});

test('supports indexed musical filters, tags, instrument links and bounded stable retrieval', () => {
  const store = createKnowledgeStore({ dbPath: ':memory:' });
  try {
    store.upsertSample({ id: hashes.kick, sha256: hashes.kick, name: 'Kick', sourcePath: 'fixtures/kick.wav', mediaType: 'audio/wav', durationSeconds: 1, features: { tempoBpm: 96, keyName: 'D', mode: 'minor' }, tags: ['drums', 'impact'] });
    store.upsertSample({ id: hashes.bass, sha256: hashes.bass, name: 'Bass pulse', sourcePath: 'fixtures/bass.wav', mediaType: 'audio/wav', durationSeconds: 4, features: { tempoBpm: 96, keyName: 'D', mode: 'minor' }, tags: ['bass', 'pulse'] });
    store.upsertSample({ id: hashes.pad, sha256: hashes.pad, name: 'Soft pad', sourcePath: 'fixtures/pad.wav', mediaType: 'audio/wav', durationSeconds: 6, features: { tempoBpm: 72, keyName: 'A', mode: 'major' }, tags: ['pad', 'sustained'] });
    store.upsertInstrument({ id: 'gm-36', name: 'Bass Drum', family: 'percussion', midiProgram: 0, lowNote: 24, highNote: 60, definition: { standard: 'GM' } });
    store.linkInstrument({ sampleId: hashes.kick, instrumentId: 'gm-36', compatibility: 0.98 });
    const hits = store.searchSamples({ instrument: 'percussion', tempoMin: 90, tempoMax: 100, keyName: 'd', mode: 'minor', tag: 'impact', limit: 500 });
    assert.equal(hits.length, 1, 'limit is clamped and combined filters are applied');
    assert.equal(hits[0].id, hashes.kick);
    assert.equal(hits[0].instruments[0].compatibility, 0.98);
    assert.equal(store.searchSamples({ query: 'bass', limit: -2 }).length, 1);
    assert.deepEqual(store.searchSamples({ tags: ['drums', 'pulse'] }).map(row => row.id), [hashes.bass, hashes.kick]);
  } finally { store.close(); }
});

test('stores musical facts with confidence and structured context', () => {
  const store = createKnowledgeStore({ dbPath: ':memory:' });
  try {
    const first = store.upsertKnowledge({ kind: 'arrangement', subject: 'villain-reveal', predicate: 'tempo-range', value: '92-100', confidence: 0.75, source: 'curated', context: { energy: 'rising' } });
    const second = store.upsertKnowledge({ kind: 'arrangement', subject: 'villain-reveal', predicate: 'tempo-range', value: '92-100', confidence: 0.9, source: 'curated', context: { energy: 'impact' } });
    assert.equal(first, second);
    const facts = store.searchKnowledge({ kind: 'arrangement', subject: 'VILLAIN-REVEAL', query: 'tempo', limit: 1000 });
    assert.equal(facts.length, 1);
    assert.equal(facts[0].confidence, 0.9);
    assert.deepEqual(facts[0].context, { energy: 'impact' });
    assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM musical_knowledge').get().count, 1);
  } finally { store.close(); }
});

test('production profiles and preference feedback update contextual rankings', () => {
  const store = createKnowledgeStore({ dbPath: ':memory:' });
  try {
    store.upsertSample({ id: hashes.kick, sha256: hashes.kick, name: 'Kick', sourcePath: 'fixtures/kick.wav' });
    store.upsertSample({ id: hashes.bass, sha256: hashes.bass, name: 'Bass', sourcePath: 'fixtures/bass.wav' });
    const profile = store.saveProfile({ id: 'vijay-cinematic', name: 'Cinematic Villain', description: 'Heavy reveal cues', settings: { bassWeight: 0.8, tempoRange: [90, 104], preferredKeys: ['D minor'] } });
    assert.deepEqual(profile.settings, { bassWeight: 0.8, tempoRange: [90, 104], preferredKeys: ['D minor'] });
    store.recordPreference({ profileId: profile.id, sampleId: hashes.kick, context: 'reveal', action: 'like', score: 1 });
    store.recordPreference({ profileId: profile.id, sampleId: hashes.kick, context: 'reveal', action: 'use', score: 0.7 });
    store.recordPreference({ profileId: profile.id, sampleId: hashes.bass, context: 'reveal', action: 'dislike', score: -1 });
    assert.deepEqual(store.preferenceFor({ profileId: profile.id, sampleId: hashes.kick, context: 'reveal' }), { feedbackCount: 2, scoreSum: 1.7, averageScore: 0.85 });
    assert.deepEqual(store.searchSamples({ profileId: profile.id, context: 'reveal', limit: 5 }).map(row => row.id), [hashes.kick, hashes.bass]);
    assert.equal(store.listProfiles().length, 1);
    assert.equal(store.getProfile('missing'), null);
  } finally { store.close(); }
});

test('persists, reopens, and rejects unsafe paths or invalid preference scores', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cinescore-intelligence-'));
  const path = join(dir, 'index.sqlite');
  t.after(async () => rm(dir, { recursive: true, force: true }));
  let store = createKnowledgeStore({ dbPath: path });
  store.upsertSample({ id: hashes.kick, sha256: hashes.kick, name: 'Kick', sourcePath: 'fixtures/kick.wav' });
  store.close();
  store = createKnowledgeStore({ dbPath: path });
  try {
    assert.equal(store.getSample(hashes.kick).name, 'Kick');
    assert.throws(() => store.upsertSample({ id: hashes.bass, sha256: hashes.bass, name: 'Bad', sourcePath: '../outside.wav' }), /relative to the configured sample root/);
    assert.throws(() => store.recordPreference({ action: 'like', score: 2 }), /score must be between/);
  } finally { store.close(); }
});
