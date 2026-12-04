import { test, expect } from '@playwright/test';
import { fixture, toneWav } from '../scripts/fixture.mjs';

test('measures actual timeline loudness and explicitly masters an export', async ({ page, request, baseURL }) => {
  await fixture(baseURL, 2, 4);
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.scoreDiagnostics?.().ready)).toBe(true);
  await page.getByRole('button', { name: 'Export…' }).click();
  await page.getByRole('button', { name: 'Analyze loudness' }).click();
  await expect(page.getByRole('dialog').getByText(/Integrated: -?\d+\.\d LUFS · Range: \d+\.\d LU · True peak: -?\d+\.\d dBTP/)).toBeVisible();
  const {token}=await (await request.get('/api/session')).json();
  const headers={Authorization:`Bearer ${token}`,'Content-Type':'audio/wav'};
  const mastered=await request.post('/api/delivery?format=wav&master=1',{headers,data:toneWav(440,4,.05)});
  expect(mastered.ok(),await mastered.text().catch(()=> '')).toBeTruthy();
  const measured=await request.post('/api/delivery?format=loudness',{headers,data:await mastered.body()});
  await expect(measured).toBeOK();
  const m=await measured.json();
  expect(m.integratedLufs).toBeGreaterThan(-17);
  expect(m.integratedLufs).toBeLessThan(-15);
  expect(m.truePeakDbfs).toBeLessThanOrEqual(-1);
});
