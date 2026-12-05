import { test, expect } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toneWav } from '../scripts/fixture.mjs';

test('sample feedback is authenticated, profile-aware, persisted locally, and not submitted twice', async ({ request, page }) => {
  const runtime = process.env.CINESCORE_QA_RUNTIME;
  test.skip(!runtime, 'Requires isolated QA runtime to avoid touching local samples');
  const samples = join(runtime, 'samples');
  try {
    await mkdir(samples, { recursive: true });
    await writeFile(join(samples, 'kick-impact.wav'), toneWav(96, .4, .25, 8000));
    expect((await request.get('/sample-preferences.css')).ok()).toBeTruthy();
    const session = await (await request.get('/api/session')).json();
    const headers = { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' };
    const started = await request.post('/api/intelligence/index', { headers, data: {} });
    expect(started.status()).toBe(202);
    const job = await started.json();
    let state = job;
    for (let attempt = 0; attempt < 40 && state.status === 'running'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      state = await (await request.get(`/api/intelligence/jobs/${job.id}`)).json();
    }
    expect(state.status).toBe('completed');

    let feedbackWrites = 0;
    page.on('request', req => { if (req.url().endsWith('/api/intelligence/feedback')) feedbackWrites++; });
    await page.goto('/');
    await page.getByRole('button', { name: 'Browse local samples' }).click();
    await expect(page.getByLabel('Production profile')).toHaveValue('cinematic-reveal');
    await page.getByLabel('Sample search mode').selectOption('intelligent');
    await page.getByRole('searchbox', { name: 'Search local samples' }).fill('kick-impact');
    const result = page.locator('.sample-result').filter({ hasText: 'kick-impact.wav' });
    await expect(result).toBeVisible();
    const like = result.getByRole('button', { name: 'Rate kick-impact.wav: like' });
    await like.click();
    await expect(result.getByText(/Saved: like · general/)).toBeVisible();
    await expect(result.getByRole('button', { name: 'Rate kick-impact.wav: like' })).toBeDisabled();
    expect(feedbackWrites).toBe(1);

    const ranked = await (await request.get('/api/intelligence/search?q=kick-impact&profileId=cinematic-reveal&context=general')).json();
    expect(ranked.items[0].preferenceScore).toBe(1);

    await page.reload();
    await page.getByRole('button', { name: 'Browse local samples' }).click();
    await expect(page.getByLabel('Production profile')).toHaveValue('cinematic-reveal');
    await page.getByLabel('Sample search mode').selectOption('intelligent');
    await page.getByRole('searchbox', { name: 'Search local samples' }).fill('kick-impact');
    const restored = page.locator('.sample-result').filter({ hasText: 'kick-impact.wav' });
    await expect(restored.getByText(/Saved: like · general/)).toBeVisible();
    await expect(restored.getByRole('button', { name: 'Change saved feedback for kick-impact.wav' })).toBeVisible();
    expect(feedbackWrites).toBe(1);
  } finally { await rm(samples, { recursive: true, force: true }); }
});
