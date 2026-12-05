import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { toneWav } from '../scripts/fixture.mjs';
import { createKnowledgeStore } from '../scripts/intelligence/knowledge-store.mjs';
import { createIntelligenceService } from '../scripts/intelligence/service.mjs';

test('indexes synthetic samples incrementally, links safe SFZ metadata, searches and plans edits', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cinescore-intelligence-fixture-'));
  await mkdir(join(root, 'audio'));
  await mkdir(join(root, 'defs'));
  await writeFile(join(root, 'audio', 'kick.wav'), toneWav(88, .25, .2, 8000));
  await writeFile(join(root, 'defs', 'cinematic-hits.sfz'), '<group> key=36\n<region> sample=../audio/kick.wav lokey=35 hikey=38 pitch_keycenter=36\n');
  t.after(async () => rm(root, { recursive:true, force:true }));
  const store = createKnowledgeStore({ dbPath:':memory:' });
  const service = createIntelligenceService({ root, store });
  t.after(() => service.close());

  const first = await service.index();
  assert.equal(first.indexed, 1);
  assert.equal(first.skipped, 0);
  assert.equal(first.definitions, 1);
  assert.equal(first.linkedSamples, 1);
  const id = createHash('sha256').update('audio/kick.wav').digest('hex');
  const saved = store.getSample(id);
  assert.equal(saved.sourcePath, 'audio/kick.wav');
  assert.match(saved.sha256, /^[a-f0-9]{64}$/);
  assert.ok(saved.instruments.length >= 1);
  assert.deepEqual(saved.features.channels, 1);

  const found = service.search({ text:'kick', limit:5 });
  assert.equal(found.length, 1);
  assert.equal(found[0].id, id);
  assert.ok(found[0].compatibility);
  const plan = await service.plan({ title:'Kick reveal', description:'kick impact for dark reveal', duration:8, bpm:96, key:'D', scale:'phrygian' }, { seed:3 });
  assert.equal(plan.tracks.length, 3);
  assert.ok(plan.samples.some(sample => sample.id === id));
  assert.ok(service.planToOperations(plan).length <= 512);

  const feedback = service.feedback({ profileId:'cinematic-reveal', sampleId:id, context:'composition', action:'like', score:1 });
  assert.equal(feedback.score, 1);
  const unchanged = await service.index();
  assert.equal(unchanged.indexed, 0);
  assert.equal(unchanged.skipped, 1);
});

test('rejects absolute and escaping SFZ references when linking library samples', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cinescore-intelligence-sfz-'));
  await mkdir(join(root, 'audio'));
  await mkdir(join(root, 'defs'));
  await writeFile(join(root, 'audio', 'kick.wav'), toneWav(88, .1, .2, 8000));
  await writeFile(join(root, 'defs', 'unsafe.sfz'), '<region> sample=/etc/passwd key=36\n');
  t.after(async () => rm(root, { recursive:true, force:true }));
  const store = createKnowledgeStore({ dbPath:':memory:' });
  const service = createIntelligenceService({ root, store });
  t.after(() => service.close());
  const result = await service.index();
  assert.equal(result.indexed, 1);
  assert.equal(result.definitions, 1);
  assert.equal(result.linkedSamples, 0);
  assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM sample_instrument WHERE source='sfz-region'").get().count, 0);
});
