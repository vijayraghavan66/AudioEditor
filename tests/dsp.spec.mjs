import { test, expect } from '@playwright/test';
import { fixture } from '../scripts/fixture.mjs';

const origin = `http://127.0.0.1:${process.env.PORT ?? 4317}`;

test('track low-pass DSP changes rendered audio rather than only UI state', async ({ page, request }) => {
  await fixture(origin, 1, 1);
  await page.goto('/');
  await expect.poll(async () => {
    try { return (await page.evaluate(() => window.scoreDiagnostics())).ready; }
    catch { return false; }
  }).toBe(true);

  const result = await page.evaluate(async () => {
    const { Engine } = await import('/engine.js');
    const { project } = await (await fetch('/api/project')).json();
    const engine = new Engine();
    const dry = await engine.render(0, 1, { project });
    const wetProject = structuredClone(project);
    wetProject.tracks[0].fx = [{ type: 'lowpass', frequency: 25, Q: 0.707 }];
    const wet = await engine.render(0, 1, { project: wetProject });
    const rms = buffer => {
      const data = buffer.getChannelData(0);
      const begin = Math.floor(0.02 * buffer.sampleRate);
      const end = Math.floor(0.9 * buffer.sampleRate);
      let sum = 0;
      for (let i = begin; i < end; i++) sum += data[i] ** 2;
      return Math.sqrt(sum / (end - begin));
    };
    return { dry: rms(dry), wet: rms(wet) };
  });
  expect(result.dry).toBeGreaterThan(0.01);
  expect(result.wet).toBeLessThan(result.dry * 0.2);
});
