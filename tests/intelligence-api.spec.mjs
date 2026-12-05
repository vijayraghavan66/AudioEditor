import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { toneWav } from '../scripts/fixture.mjs';

const timeout = 10_000;
async function token(request) {
  const response = await request.get('/api/session', { timeout });
  expect(response.ok()).toBeTruthy();
  return (await response.json()).token;
}
async function pollJob(request, id) {
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await request.get(`/api/intelligence/jobs/${id}`, { timeout });
    expect(response.ok()).toBeTruthy();
    const job = await response.json();
    if (job.status !== 'running') return job;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  throw new Error('Sample indexing did not finish in time');
}

test('local AI intelligence indexes synthetic audio, searches, plans, applies and learns', async ({ request }) => {
  const runtime = process.env.CINESCORE_QA_RUNTIME;
  test.skip(!runtime, 'Requires isolated QA runtime to avoid touching local samples');
  const sampleRoot = join(runtime, 'samples');
  const session = await token(request);
  const headers = { Authorization:`Bearer ${session}`, 'Content-Type':'application/json' };
  try {
    await mkdir(join(sampleRoot, 'audio'), { recursive:true });
    await writeFile(join(sampleRoot, 'audio', 'kick-impact.wav'), toneWav(95, .25, .2, 8000));
    const before = await request.get('/api/intelligence/status', { timeout });
    expect(await before.json()).toMatchObject({ schemaVersion:2, indexedSamples:0 });

    const started = await request.post('/api/intelligence/index', { headers, data:{ full:true }, timeout });
    expect(started.status()).toBe(202);
    const job = await pollJob(request, (await started.json()).id);
    expect(job.status).toBe('completed');
    expect(job.result).toMatchObject({ indexed:1, skipped:0 });

    const search = await request.get('/api/intelligence/search?q=kick-impact&limit=5', { timeout });
    expect(search.ok()).toBeTruthy();
    const results = await search.json();
    expect(results.items).toHaveLength(1);
    expect(results.items[0].sourcePath).toBe('audio/kick-impact.wav');
    expect(results.items[0].sha256).toBeUndefined();
    expect(results.items[0].contentId).toMatch(/^[a-f0-9]{64}$/);

    const planResponse = await request.post('/api/intelligence/plan', { headers, data:{
      brief:{ title:'Kick reveal', description:'kick impact for a dark reveal', duration:8, bpm:96, key:'D', scale:'phrygian' },
      profileId:'cinematic-reveal', seed:4,
    }, timeout });
    expect(planResponse.ok()).toBeTruthy();
    const { plan, operations } = await planResponse.json();
    expect(plan.tracks).toHaveLength(3);
    expect(plan.samples.some(sample => sample.name === 'kick-impact.wav')).toBe(true);
    expect(operations.some(operation => operation.op === 'add_note')).toBe(true);

    const project = await (await request.get('/api/project', { timeout })).json();
    const applied = await request.post('/api/intelligence/apply', { headers, data:{ revision:project.revision, plan, label:'Apply synthetic director plan' }, timeout });
    expect(applied.ok()).toBeTruthy();
    expect((await applied.json()).applied).toBe(operations.length);
    const updated = await (await request.get('/api/project', { timeout })).json();
    expect(updated.revision).toBeGreaterThan(project.revision);
    expect(updated.project.tracks.filter(track => track.kind === 'midi')).toHaveLength(
      project.project.tracks.filter(track => track.kind === 'midi').length + plan.tracks.length,
    );

    const feedback = await request.post('/api/intelligence/feedback', { headers, data:{ sampleId:results.items[0].id, profileId:'cinematic-reveal', context:'composition', action:'like', score:1 }, timeout });
    expect(feedback.status()).toBe(201);
    const ranked = await request.get('/api/intelligence/search?q=kick-impact&profileId=cinematic-reveal&context=composition', { timeout });
    expect((await ranked.json()).items[0].preferenceScore).toBe(1);

    const unauthenticated = await request.post('/api/intelligence/index', { data:{ full:true }, timeout });
    expect(unauthenticated.status()).toBe(401);
  } finally {
    await rm(sampleRoot, { recursive:true, force:true });
  }
});
