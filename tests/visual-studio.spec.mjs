import { test, expect } from '@playwright/test';
import { fixture } from '../scripts/fixture.mjs';

test('studio controls and arrangement remain usable at desktop and compact widths', async ({ page, baseURL }, info) => {
  await fixture(baseURL);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.scoreDiagnostics?.().ready)).toBe(true);
  await expect(page.locator('.wave').first()).toBeVisible();
  await expect.poll(() => page.locator('.wave').first().evaluate(canvas => canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(Boolean))).toBe(true);
  for (const [width, height] of [[1440, 900], [1024, 768]]) {
    await page.setViewportSize({ width, height });
    const arrangement = page.locator('#arrangement');
    await expect(arrangement).toBeInViewport();
    for (const caption of ['Play', 'Projects']) await expect(page.getByRole('button', { name: caption, exact: true })).toBeInViewport();
    const box = await arrangement.boundingBox();
    expect(box.width).toBeGreaterThan(280);
    expect(box.height).toBeGreaterThan(145);
    await page.screenshot({ path: info.outputPath(`arrangement-${width}.png`) });
  }
  await page.getByRole('button', { name: '＋ MIDI', exact: true }).click();
  await expect(page.locator('.piano')).toBeInViewport();
  await page.screenshot({ path: info.outputPath('piano-roll-1024.png') });
});
