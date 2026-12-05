import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { installSfzPack, prepareSfzPack, writeSfzManifests } from '../scripts/sfz-onboarding.mjs';
import { onboardCli } from '../scripts/onboard-sfz.mjs';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'sfz-pack-'));
  await mkdir(join(root, 'Samples'));
  const samples = new Map([
    ['Samples/low.wav', Buffer.from('wave bytes low')],
    ['Samples/high.wav', Buffer.from('wave bytes high')],
  ]);
  for (const [path, bytes] of samples) await writeFile(join(root, path), bytes);
  await writeFile(join(root, 'keys.sfz'), `// minimal sample instrument
<global> lokey=48 hikey=71
<group> hikey=59
<region> sample="Samples/low.wav" pitch_keycenter=48 lovel=1 hivel=64 articulation=soft
<region> sample="Samples/low.wav" pitch_keycenter=48 lovel=65 hivel=127 articulation=staccato
<group> lokey=60 hikey=71
<region> sample=Samples/high.wav key=66
`);
  return { root, samples };
}

test('prepares sample map and standard hash manifest from inherited SFZ regions', async () => {
  const { root, samples } = await fixture();
  try {
    const prepared = await prepareSfzPack(root, 'keys.sfz', 'Recorded Keys');
    assert.equal(prepared.sources.length, 2);
    assert.deepEqual(prepared.regions.map(({ low, high, root, velocityLow, velocityHigh, articulation }) => [low, high, root, velocityLow, velocityHigh, articulation]), [
      [48, 59, 48, 0, .5, 'soft'], [48, 59, 48, .5079365079365079, 1, 'staccato'], [60, 71, 66, 0, 1, undefined],
    ]);
    assert.deepEqual(prepared.track.sampleMap.map(({pitch,lowPitch,highPitch,velocityLow,velocityHigh,articulation})=>[pitch,lowPitch,highPitch,velocityLow,velocityHigh,articulation]),[
      [48,48,59,0,.5,'soft'],[48,48,59,.5079365079365079,1,'staccato'],[66,60,71,0,1,undefined],
    ]);
    assert.deepEqual(prepared.track, { kind: 'midi', instrument: 'sample', sampleBank: 'Recorded Keys', sampleMap: prepared.bank['Recorded Keys'] });
    for (const source of prepared.sources) {
      assert.equal(source.sha256, createHash('sha256').update(samples.get(source.file)).digest('hex'));
      assert.equal(source.type, 'audio/wav');
    }
    const outputs = await writeSfzManifests(root, prepared);
    assert.deepEqual(JSON.parse(await readFile(outputs.instruments, 'utf8')), prepared.bank);
    const manifest = JSON.parse(await readFile(outputs.manifest, 'utf8'));
    assert.equal(manifest.sources.length, 2);
    await assert.rejects(writeSfzManifests(root, prepared), /EEXIST/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rejects traversal, outside symlinks, duplicate roots and malformed maps', async () => {
  const { root } = await fixture();
  const outside = await mkdtemp(join(tmpdir(), 'sfz-outside-'));
  try {
    await writeFile(join(outside, 'outside.wav'), 'private sample');
    await symlink(join(outside, 'outside.wav'), join(root, 'Samples', 'linked.wav'));
    await writeFile(join(root, 'traversal.sfz'), '<region> sample=../outside.wav key=60\n');
    await assert.rejects(prepareSfzPack(root, 'traversal.sfz', 'Bad'), /may not contain '\.\.'/);
    await writeFile(join(root, 'symlink.sfz'), '<region> sample=Samples/linked.wav key=60\n');
    await assert.rejects(prepareSfzPack(root, 'symlink.sfz', 'Bad'), /resolves outside the selected pack/);
    await writeFile(join(root, 'duplicate.sfz'), '<region> sample=Samples/low.wav key=60 lovel=1 hivel=90\n<region> sample=Samples/high.wav key=60 lovel=1 hivel=90\n');
    await assert.rejects(prepareSfzPack(root, 'duplicate.sfz', 'Bad'), /same sample zone at root key 60/);
    await writeFile(join(root, 'bad-velocity.sfz'), '<region> sample=Samples/low.wav key=60 lovel=100 hivel=20\n');
    await assert.rejects(prepareSfzPack(root, 'bad-velocity.sfz', 'Bad'), /lovel above hivel/);
    await writeFile(join(root, 'missing.sfz'), '<region> key=60\n');
    await assert.rejects(prepareSfzPack(root, 'missing.sfz', 'Bad'), /has no sample=/);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('registers sources with the local asset API and checks content IDs', async () => {
  const { root } = await fixture();
  const requests = [], originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith('/api/session')) return new Response(JSON.stringify({ token: 'local-test-token' }), { status: 200, headers: { 'content-type': 'application/json' } });
    const body = Buffer.from(await options.body.arrayBuffer());
    const row = { url, method: options.method, auth: options.headers.Authorization, type: options.headers['Content-Type'], filename: options.headers['X-Filename'], id: createHash('sha256').update(body).digest('hex') };
    requests.push(row);
    return new Response(JSON.stringify({ id: row.id }), { status: 201, headers: { 'content-type': 'application/json' } });
  };
  try {
    const prepared = await prepareSfzPack(root, 'keys.sfz', 'Recorded Keys');
    await installSfzPack(prepared, root, 'http://studio.test');
    assert.equal(requests.length, 2);
    assert.ok(requests.every(row => row.url === 'http://studio.test/api/assets' && row.method === 'POST' && row.auth === 'Bearer local-test-token'));
    assert.deepEqual(new Set(requests.map(row => row.id)), new Set(prepared.sources.map(row => row.sha256)));
  } finally {
    globalThis.fetch = originalFetch;
    await rm(root, { recursive: true, force: true });
  }
});

test('CLI accepts workspace-relative pack paths and rejects absolute paths', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'sfz-workspace-'));
  const pack = join(workspace, 'my-pack');
  try {
    await mkdir(pack);
    await writeFile(join(pack, 'one.wav'), 'one sample');
    await writeFile(join(pack, 'one.sfz'), '<region> sample=one.wav key=60\n');
    const result = await onboardCli(['my-pack', 'one.sfz', 'One Sample'], workspace);
    assert.equal(result.sources, 1);
    assert.equal(result.regions, 1);
    assert.equal(result.installed, false);
    await assert.rejects(onboardCli([pack, 'one.sfz', 'One Sample'], workspace), /workspace-relative/);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
