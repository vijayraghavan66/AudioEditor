import { test, expect } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toneWav } from '../scripts/fixture.mjs';

test('catalogue searches, pages, previews lazily, and imports a managed sample', async ({ request, page }) => {
  const runtime = process.env.CINESCORE_QA_RUNTIME;
  test.skip(!runtime, 'Requires isolated QA runtime to avoid touching local samples');
  const samples = join(runtime, 'samples');
  const audio = toneWav(640,.6);
  try {
    await mkdir(join(samples, 'Fixture Pack'), { recursive: true });
    await writeFile(join(samples, 'Fixture Pack', 'Bright.wav'), audio);
    await writeFile(join(samples, '.hidden.wav'), audio);
    await mkdir(join(samples, 'downloads'), { recursive: true });
    await writeFile(join(samples, 'downloads', 'ignored.wav'), audio);
    const first = await request.get('/api/sample-catalogue?q=Bright&page=1&limit=1');
    expect(first.ok()).toBeTruthy();
    const data = await first.json();
    expect(data.total).toBe(1);
    expect(data.items[0]).toMatchObject({ name: 'Bright.wav', provenance: 'Fixture Pack/Bright.wav' });
    const id = data.items[0].id;
    const preview = await request.get(`/api/sample-catalogue/${id}/preview`);
    expect(await preview.body()).toEqual(audio);
    const before = await (await request.get('/api/assets')).json();
    expect(before.some(asset => asset.name === 'Bright.wav')).toBeFalsy();

    await page.goto('/');
    await page.getByRole('button',{name:'Browse local samples'}).click();
    await page.getByRole('searchbox',{name:'Search local samples'}).fill('Bright');
    await page.getByRole('button',{name:'Preview Bright.wav'}).click();
    await expect.poll(()=>page.locator('audio[aria-label="Sample preview"]').evaluate(a=>a.currentTime)).toBeGreaterThan(0);
    const session = await (await request.get('/api/session')).json();
    const imported = await request.post(`/api/sample-catalogue/${id}/import`, {
      headers: { Authorization: `Bearer ${session.token}` },
    });
    expect(imported.status()).toBe(201);
    const asset = await imported.json();
    expect(asset).toMatchObject({ name: 'Bright.wav', type: 'audio/wav', provenance: 'Fixture Pack/Bright.wav' });
    expect((await request.get(`/api/assets/${asset.id}`)).ok()).toBeTruthy();
    expect((await request.post(`/api/sample-catalogue/${id}/import`)).status()).toBe(401);
    await page.getByRole('button',{name:'Place Bright.wav'}).click();
    await expect(page.locator('.clip[aria-label="Bright.wav"]')).toBeVisible();
  } finally {
    await rm(samples, { recursive: true, force: true });
  }
});
