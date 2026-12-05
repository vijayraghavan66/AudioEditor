import { test, expect } from '@playwright/test';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toneWav } from '../scripts/fixture.mjs';

test('intelligent browser filters explain matches and compares two local previews A/B', async ({ request, page }) => {
  const runtime = process.env.CINESCORE_QA_RUNTIME;
  test.skip(!runtime, 'Requires isolated QA runtime to avoid touching local samples');
  const samples = join(runtime, 'samples');
  try {
    await mkdir(samples, { recursive: true });
    await writeFile(join(samples, 'Tabla Rhythm.wav'), toneWav(140, .4, .25, 8000));
    await writeFile(join(samples, 'Tabla Bright.wav'), toneWav(440, .4, .25, 8000));
    const stylesheet = await request.get('/sample-catalogue.css');
    expect(stylesheet.ok()).toBeTruthy();
    const session = await (await request.get('/api/session')).json();
    const started = await request.post('/api/intelligence/index', {
      headers: { Authorization: `Bearer ${session.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({}),
    });
    expect(started.status()).toBe(202);
    const job = await started.json();
    let state = job;
    for (let attempt = 0; attempt < 40 && state.status === 'running'; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      state = await (await request.get(`/api/intelligence/jobs/${job.id}`)).json();
    }
    expect(state.status).toBe('completed');

    await page.goto('/');
    await page.getByRole('button', { name: 'Browse local samples' }).click();
    await page.getByLabel('Sample search mode').selectOption('intelligent');
    await page.getByRole('searchbox', { name: 'Search local samples' }).fill('tabla');
    await expect(page.getByText(/Why it matched/).first()).toBeVisible();
    await expect(page.locator('.sample-match-score').first()).toBeVisible();
    await page.getByLabel('Instrument family').selectOption('Percussive');
    await expect(page.locator('.sample-result')).toHaveCount(2);

    await page.getByRole('button', { name: 'Set A to Tabla Rhythm.wav' }).click();
    await page.getByRole('button', { name: 'Set B to Tabla Bright.wav' }).click();
    const compare = page.getByRole('button', { name: 'Play A · next B' });
    await expect(compare).toBeEnabled();
    await compare.click();
    await expect(page.locator('audio[aria-label="Sample preview"]')).toHaveAttribute('src', /[a-f0-9]{64}/);
    await expect(page.getByRole('status').filter({ hasText: 'Playing A: Tabla Rhythm.wav' })).toBeVisible();
    await page.getByRole('button', { name: 'Play B · next A' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Playing B: Tabla Bright.wav' })).toBeVisible();
  } finally { await rm(samples, { recursive: true, force: true }); }
});
