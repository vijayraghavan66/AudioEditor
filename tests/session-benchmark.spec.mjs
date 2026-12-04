import { test, expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { fixture } from '../scripts/fixture.mjs';

const soakSeconds = Number(process.env.CINESCORE_SOAK_SECONDS ?? 0);

test('opt-in 32-track looping playback soak', async ({ page, browser, baseURL, request }, info) => {
  test.skip(!Number.isInteger(soakSeconds) || soakSeconds < 10 || soakSeconds > 1800,
    'Set CINESCORE_SOAK_SECONDS to 10–1800 in the isolated QA runner');
  test.setTimeout((soakSeconds + 60) * 1000);
  const state = await fixture(baseURL, 32, 8);
  const { token } = await (await request.get('/api/session')).json();
  await expect(await request.put('/api/project', { headers: { Authorization: `Bearer ${token}` }, data: {
    revision: state.revision, label: 'Set soak test loop', project: { ...state.project, loop: { start: 1, end: 7 } },
  } })).toBeOK();
  const faults = [];
  page.on('pageerror', error => faults.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  const boot = Date.now();
  await page.goto('/');
  await expect.poll(() => page.evaluate(() => window.scoreDiagnostics?.().ready)).toBe(true);
  const startupMs = Date.now() - boot;
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.scoreDiagnostics().meter.rms)).toBeGreaterThan(0.025);
  const cdp = await browser.newBrowserCDPSession();
  async function snapshot() {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    const processes = processInfo.filter(p => Number.isInteger(p.id) && p.id > 0);
    const rssByPid = new Map(execFileSync('ps', ['-o', 'pid=,rss=', '-p', processes.map(p => p.id).join(',')], { encoding: 'utf8' })
      .trim().split('\n').map(line => line.trim().split(/\s+/).map(Number)));
    return { processes, chromeRssKiB: processes.reduce((sum, p) => sum + (rssByPid.get(p.id) ?? 0), 0),
      renderRssKiB: processes.filter(p => p.type === 'renderer').reduce((sum, p) => sum + (rssByPid.get(p.id) ?? 0), 0) };
  }
  const initial = await snapshot();
  const measured = await page.evaluate(seconds => new Promise(resolve => {
    const frames = []; let start, prev, transport, wraps = 0, silentFrames = 0, longestSilentRun = 0, silentRun = 0;
    function step(t) {
      start ??= t;
      if (prev !== undefined) frames.push(t - prev);
      prev = t;
      const d = window.scoreDiagnostics();
      if (transport !== undefined && d.time < transport - 1) wraps++;
      transport = d.time;
      if (d.meter.rms < 0.001) { silentFrames++; longestSilentRun = Math.max(++silentRun, longestSilentRun); }
      else silentRun = 0;
      if (t - start < seconds * 1000) return requestAnimationFrame(step);
      frames.sort((a, b) => a - b);
      const percentile = q => frames[Math.min(frames.length - 1, Math.floor(frames.length * q))];
      resolve({ elapsedSeconds: (t - start) / 1000, frames: frames.length, p50Ms: percentile(.5), p95Ms: percentile(.95),
        p99Ms: percentile(.99), maximumFrameMs: frames.at(-1), wraps, silentFrames, longestSilentRun, playing: d.playing });
    }
    requestAnimationFrame(step);
  }), soakSeconds);
  const final = await snapshot();
  await cdp.detach();
  const cpuByPid = new Map(initial.processes.map(p => [p.id, p.cpuTime]));
  const cpuSeconds = final.processes.reduce((sum, p) => sum + Math.max(0, p.cpuTime - (cpuByPid.get(p.id) ?? 0)), 0);
  const metrics = { startupMs, ...measured, cpuSeconds, meanChromeCpuPercentOfOneCore: 100 * cpuSeconds / measured.elapsedSeconds,
    chromeRssKiB: [initial.chromeRssKiB, final.chromeRssKiB], rendererRssKiB: [initial.renderRssKiB, final.renderRssKiB] };
  console.log('Chrome 32-track soak:', JSON.stringify(metrics));
  await info.attach('soak-metrics', { body: JSON.stringify(metrics, null, 2), contentType: 'application/json' });
  expect(faults).toEqual([]);
  expect(measured.playing).toBe(true);
  expect(measured.wraps).toBeGreaterThanOrEqual(Math.floor(soakSeconds / 6) - 1);
  expect(measured.longestSilentRun).toBeLessThan(4);
});
