import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { test, expect } from '@playwright/test';
import { fixture } from '../scripts/fixture.mjs';

const exec = promisify(execFile);
const origin = `http://127.0.0.1:${process.env.PORT ?? 4317}`;
const render = (...args) => exec(process.execPath, ['scripts/studio.mjs', 'export', ...args.map(String)], { timeout: 40_000 });

test('model CLI renders the exact saved mix and rejects revisions and invalid formats', async ({ request, page }) => {
  await fixture(origin, 2, 2);
  const { revision } = await (await request.get('/api/project')).json();
  await expect(render('wav', revision - 1)).rejects.toThrow(/Revision conflict/);
  await expect(render('mp4', revision)).rejects.toThrow(/Add a picture/);
  await expect(render('unknown', revision)).rejects.toThrow(/Invalid arguments.format/);
  const { stdout } = await render('wav', revision);
  const result = JSON.parse(stdout);
  try {
    expect(result).toMatchObject({ revision, format: 'wav' });
    const model = await readFile(result.path);
    expect(model.toString('ascii', 0, 4)).toBe('RIFF');
    expect(model.readUInt32LE(24)).toBe(48000);
    expect(model.readUInt16LE(34)).toBe(24);
    expect(model.subarray(44).some(byte => byte !== 0)).toBe(true);
    await page.goto('/');
    await expect.poll(() => page.evaluate(() => window.scoreDiagnostics?.().ready)).toBe(true);
    await page.getByRole('button', { name: 'Export…', exact: true }).click();
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Render / Download' }).click();
    expect((await readFile(await (await download).path())).equals(model), 'browser and CLI WAVs must match').toBe(true);
    expect((await (await request.get('/api/project')).json()).revision).toBe(revision);
  } finally { await rm(dirname(result.path), { recursive: true, force: true }); }
});
