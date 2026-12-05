import { expect, test } from '@playwright/test';

test('Music Director resumes supervised tasks, previews A/B locally, and applies only after approval', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#status')).toContainText('Saved');
  await page.getByRole('button', { name: 'Open Music Director' }).click();

  const prompt = page.getByRole('textbox', { name: 'Ask the Music Director' });
  await expect(prompt).toBeVisible();
  await prompt.fill('Carnatic raga Mohanam, tala Adi, tonic F#, dark reveal, 96 BPM, D minor, 12 seconds');
  await page.getByRole('button', { name: 'Draft A/B ideas' }).click();

  await expect(page.getByRole('tab', { name: 'Variation A' })).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Variation B' })).toBeVisible();
  await expect(page.getByRole('heading', { name: /Carnatic raga Mohanam/i })).toBeVisible();
  await expect(page.locator('.director-visual-card .director-indian-context')).toHaveCount(2);
  await expect(page.locator('.director-visual-card .director-indian-context').first()).toContainText(/carnatic · Mohanam · Adi tala · tonic F#/i);
  const original = await page.evaluate(() => window.scoreDiagnostics().revision);
  await page.getByText(/Inspect .* proposed timeline edits/).click();
  await expect(page.getByRole('list', { name: 'Proposed timeline edits' })).toBeVisible();

  await page.getByRole('button', { name: 'Listen A' }).click();
  await expect(page.locator('.director-status')).toContainText(/Playing local synth preview A/);
  expect(await page.evaluate(() => window.scoreDiagnostics().revision)).toBe(original);
  await page.getByRole('button', { name: /Stop A/ }).click();
  expect(await page.evaluate(() => window.scoreDiagnostics().revision)).toBe(original);

  await page.getByRole('button', { name: 'Approve and apply variation A' }).click();
  await expect.poll(() => page.evaluate(() => window.scoreDiagnostics().revision)).toBeGreaterThan(original);
  await expect(page.locator('#status')).toContainText('Saved');
  await expect(page.locator('#timeline .track-row')).not.toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Approve and apply variation B' })).toHaveCount(0);
});
