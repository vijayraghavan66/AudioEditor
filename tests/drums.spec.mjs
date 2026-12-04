import { test, expect } from '@playwright/test';

const origin = `http://127.0.0.1:${process.env.PORT ?? 4317}`;

test('drum step sequencer writes and clears arrangement MIDI notes', async ({ page, request }) => {
  const { token } = await (await request.get('/api/session')).json();
  const state = await (await request.get('/api/project')).json();
  const project = { ...state.project, name: 'Drum Sequencer QA', bpm: 120, duration: 8, tracks: [], markers: [], loop: null, video: null };
  const reset = await request.put('/api/project', {
    headers: { Authorization: `Bearer ${token}` },
    data: { revision: state.revision, project, label: 'Drum sequencer QA reset' },
  });
  expect(reset.ok()).toBeTruthy();

  await page.goto('/');
  await expect.poll(async () => page.evaluate(() => window.scoreDiagnostics?.().ready)).toBe(true);
  await page.getByRole('button', { name: '＋ MIDI' }).click();
  await expect(page.locator('.piano')).toBeVisible();
  await page.getByRole('button', { name: 'Drum sequencer', exact: true }).click();
  await expect(page.getByRole('grid', { name: 'One-bar drum step sequencer' })).toBeVisible();

  await page.getByRole('gridcell', { name: 'Kick step 1', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/project')).json()).project.tracks[0].notes.length).toBe(1);
  await page.getByRole('gridcell', { name: 'Closed hat step 5', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/project')).json()).project.tracks[0].notes.length).toBe(2);
  // Wait for the grid redraw before focusing a field that the redraw replaces.
  await expect(page.getByRole('gridcell', { name: 'Closed hat step 5', exact: true })).toHaveAttribute('aria-pressed', 'true');

  const bar=page.getByRole('spinbutton', { name: 'Drum pattern bar' });
  await bar.fill('2');
  await bar.press('Tab');
  await expect(page.getByRole('gridcell',{name:'Kick step 1',exact:true})).toHaveAttribute('aria-pressed','false');
  await page.getByRole('gridcell', { name: 'Snare step 1', exact: true }).click();
  await expect.poll(async () => (await (await request.get('/api/project')).json()).project.tracks[0].notes.length).toBe(3);
  await page.getByRole('button', { name: 'Clear bar' }).click();
  // Wait for the committed revision to reach the browser and redraw the sequencer.
  // The API can expose the new note count before the old bar field is replaced.
  await expect(page.getByRole('gridcell', { name: 'Snare step 1', exact: true })).toHaveAttribute('aria-pressed','false');
  await expect.poll(async () => (await (await request.get('/api/project')).json()).project.tracks[0].notes.length).toBe(2);

  const saved = (await (await request.get('/api/project')).json()).project.tracks[0].notes;
  expect(saved.map(note => [note.pitch, note.start]).sort((a, b) => a[1] - b[1])).toEqual([[36, 0], [42, .5]]);
  await bar.fill('1');
  await bar.press('Tab');
  const kick = page.getByRole('gridcell', { name: 'Kick step 1', exact: true });
  await expect(kick).toHaveAttribute('aria-pressed','true');
  await kick.click();
  await expect.poll(async () => (await (await request.get('/api/project')).json()).project.tracks[0].notes.length).toBe(1);
  await page.getByRole('button', { name: 'Piano tools' }).click();
  await expect(page.getByRole('button', { name: 'Drum sequencer', exact: true })).toBeVisible();
});
