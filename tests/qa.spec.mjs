import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

const checkout = new URL('../', import.meta.url);
const studio = existsSync(new URL('public/app.js', checkout)) ? checkout : new URL('../../', checkout);
const { toneWav } = await import(new URL('scripts/fixture.mjs', studio));
const mockOrigin = 'http://127.0.0.1:4317';
const foreignOrigin = 'http://localhost:4318';
const timeout = 5_000;

function emptyProject(name = 'QA session') {
  return {
    name, bpm: 120, key: 'D minor', fps: 24, tracks: [], markers: [],
    loop: null, master: 1, video: null, duration: 2,
  };
}

function track(overrides = {}) {
  return {
    id: 'qa-track', name: 'QA track', color: '#d9a76e', gain: 1, pan: 0,
    mute: false, solo: false, clips: [], ...overrides,
  };
}

function auth(token) {
  return { Authorization: `Bearer ${token}` };
}

async function readProject(request) {
  const response = await request.get('/api/project', { timeout });
  await expect(response).toBeOK();
  const state = await response.json();
  expect(Number.isSafeInteger(state.revision)).toBe(true);
  expect(state.project.tracks).toEqual(expect.any(Array));
  expect(state.activity).toEqual(expect.any(Array));
  return state;
}

async function sessionToken(request) {
  const response = await request.get('/api/session', { timeout });
  await expect(response).toBeOK();
  const { token } = await response.json();
  expect(token).toEqual(expect.any(String));
  expect(token.length).toBeGreaterThan(0);
  return token;
}

function writeProject(request, revision, project, label, headers = {}) {
  return request.put('/api/project', { data: { revision, project, label }, headers, timeout });
}

function upload(request, bytes, name, headers = {}) {
  return request.post('/api/assets', {
    data: bytes,
    headers: { 'Content-Type': 'audio/wav', 'X-Filename': encodeURIComponent(name), ...headers },
    timeout,
  });
}

async function expectDenied(response) {
  expect([401, 403]).toContain(response.status());
}

async function expectBadRequest(response) {
  expect([400, 422]).toContain(response.status());
}

async function readProjectEvent(reader, revision) {
  const decoder = new TextDecoder();
  let pending = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) throw new Error(`Project event stream ended before revision ${revision}`);
    pending += decoder.decode(value, { stream: true });
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop();
    for (const frame of frames) {
      const lines = frame.split(/\r?\n/);
      if (!lines.some(line => /^event: *project$/.test(line))) continue;
      const data = JSON.parse(lines.filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart()).join('\n'));
      if (data.revision === revision) return data;
      expect(data.revision, 'SSE skipped the committed revision').toBeLessThan(revision);
    }
  }
}

test.describe('live loopback API', () => {
  test.beforeEach(({ baseURL }) => {
    const origin = new URL(baseURL ?? mockOrigin);
    expect(['127.0.0.1', 'localhost', '[::1]']).toContain(origin.hostname);
  });

  test('validates malformed requests and project fields without changing project or activity', async ({ request }) => {
    const { revision } = await readProject(request);
    const token = await sessionToken(request);
    const headers = auth(token);
    await expectBadRequest(await request.put('/api/project', {
      headers: { ...headers, 'Content-Type': 'application/json' }, data: '{', timeout,
    }));
    const project = emptyProject();
    const badProjects = [
      ['missing project', undefined],
      ['non-array tracks', { ...project, tracks: null }],
      ['track count boundary', { ...project, tracks: Array.from({length: 513}, (_, i) => track({ id: `track-${i}` })) }],
      ['timeline duration boundary', { ...project, duration: 86401 }],
      ['pan outside the contract', { ...project, tracks: [track({ pan: 1.1 })] }],
      ['invalid asset id', { ...project, video: { asset: 'invalid-id', start: 0 } }],
      ['unregistered video asset', { ...project, video: { asset: createHash('sha256').update(randomUUID()).digest('hex'), start: 0 } }],
      ['invalid MIDI velocity', { ...project, tracks: [track({
        kind: 'midi', instrument: 'sine',
        notes: [{ id: 'qa-note', pitch: 60, start: 0, duration: 1, velocity: 2 }],
      })] }],
    ];
    const before = await readProject(request);
    expect(before.revision).toBe(revision);
    for (const [label, invalid] of badProjects) {
      await test.step(label, async () => {
        await expectBadRequest(await writeProject(request, revision, invalid, label, headers));
      });
    }
    expect(await readProject(request)).toEqual(before);
  });

  test('requires write credentials and rejects foreign browser origins and unexpected Host headers', async ({ request, baseURL }) => {
    const before = await readProject(request);
    const token = await sessionToken(request);
    const bytes = toneWav(523, 0.125);
    const name = 'qa-auth.wav';
    const label = 'QA credential check';
    const origin = new URL(baseURL ?? mockOrigin).origin;
    const outside = origin === foreignOrigin ? 'http://localhost:4319' : foreignOrigin;
    const localSession = await request.get('/api/session', { headers: { Origin: origin }, timeout });
    await expect(localSession).toBeOK();
    expect((await localSession.json()).token).toEqual(expect.any(String));

    for (const headers of [{}, auth(`invalid-${token}`)]) {
      await expectDenied(await writeProject(request, before.revision, before.project, label, headers));
      await expectDenied(await upload(request, bytes, name, headers));
    }

    const foreign = { Origin: outside };
    for (const path of ['/api/session', '/api/project', '/api/assets', '/api/events']) {
      const response = await request.get(path, { headers: foreign, timeout });
      expect([400, 403], path).toContain(response.status());
    }
    const foreignWrite = { ...auth(token), ...foreign };
    expect([400, 403]).toContain((await writeProject(request, before.revision, before.project, label, foreignWrite)).status());
    expect([400, 403]).toContain((await upload(request, bytes, name, foreignWrite)).status());

    const preflight = await request.fetch('/api/project', {
      method: 'OPTIONS',
      headers: {
        ...foreign, 'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
      timeout,
    });
    expect([outside, '*']).not.toContain(preflight.headers()['access-control-allow-origin']);

    const wrongHost = await request.get('/api/session', { headers: { Host: 'qa.invalid' }, timeout });
    expect([400, 403, 421]).toContain(wrongHost.status());
    expect(await readProject(request)).toEqual(before);
  });

  test('uploads a content-addressed WAV and serves its original bytes and a range', async ({ request }) => {
    const token = await sessionToken(request);
    const bytes = toneWav(731, 0.375);
    const name = 'QA café tone.wav';
    const id = createHash('sha256').update(bytes).digest('hex');
    const response = await upload(request, bytes, name, auth(token));
    await expect(response).toBeOK();
    expect(await response.json()).toMatchObject({ id, name, size: bytes.length, type: 'audio/wav' });

    const assets = await request.get('/api/assets', { timeout });
    await expect(assets).toBeOK();
    expect(await assets.json()).toContainEqual(expect.objectContaining({ id, size: bytes.length, type: 'audio/wav' }));

    const path = `/api/assets/${id}`;
    const full = await request.get(path, { timeout });
    await expect(full).toBeOK();
    expect(full.headers()['content-type']).toMatch(/^audio\/wav\b/i);
    expect(await full.body()).toEqual(bytes);
    const partial = await request.get(path, { headers: { Range: 'bytes=8-31' }, timeout });
    expect(partial.status()).toBe(206);
    expect(partial.headers()['content-range']).toBe(`bytes 8-31/${bytes.length}`);
    expect(await partial.body()).toEqual(bytes.subarray(8, 32));
    const unsatisfiable = await request.get(path, { headers: { Range: `bytes=${bytes.length}-` }, timeout });
    expect(unsatisfiable.status()).toBe(416);
  });

  test('publishes committed revisions to SSE and rejects a stale writer without changing state', async ({ request, baseURL }) => {
    const token = await sessionToken(request);
    const headers = auth(token);
    const before = await readProject(request);
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    let committedRevision;
    try {
      const origin = baseURL ?? mockOrigin;
      const stream = await fetch(new URL('/api/events', origin), {
        headers: { Accept: 'text/event-stream', Origin: new URL(origin).origin },
        signal,
      });
      expect(stream.ok).toBe(true);
      expect(stream.headers.get('content-type')).toMatch(/^text\/event-stream\b/i);
      const reader = stream.body.getReader();

      const name = `QA revision ${randomUUID()}`;
      const winner = { ...before.project, name };
      const put = await writeProject(request, before.revision, winner, name, headers);
      await expect(put).toBeOK();
      const committed = await put.json();
      committedRevision = committed.revision;
      expect(committedRevision).toBeGreaterThan(before.revision);
      expect(committed.project.name).toBe(name);
      expect(committed.activity).toEqual(expect.any(Array));
      expect(await readProjectEvent(reader, committedRevision)).toEqual(committed);

      const stale = await writeProject(request, before.revision, { ...winner, name: 'Stale QA write' }, 'Stale QA write', headers);
      expect(stale.status()).toBe(409);
      expect(await readProject(request)).toEqual(committed);
    } finally {
      controller.abort();
      if (committedRevision !== undefined) {
        const current = await readProject(request);
        if (current.revision === committedRevision) {
          const restored = await writeProject(request, committedRevision, before.project, 'Restore QA project', headers);
          await expect(restored).toBeOK();
        }
      }
    }
  });
});

test.describe('browser integration with intercepted API', () => {
  test('imports local WAV, renders its waveform, and reloads the saved clip', async ({ page }) => {
    const bytes = toneWav(440, 0.75);
    const name = 'QA café clip.wav';
    const id = createHash('sha256').update(bytes).digest('hex');
    const asset = { id, name, size: bytes.length, type: 'audio/wav' };
    const assets = [];
    const errors = [];
    let state = { revision: 0, project: emptyProject(), activity: [] };

    page.on('pageerror', error => errors.push(error.message));
    await serveStudio(page, async (route, path) => {
      const request = route.request();
      if (path === '/api/assets' && request.method() === 'POST') {
        expect(request.headers()).toMatchObject({
          authorization: 'Bearer qa-session', 'content-type': 'audio/wav', 'x-filename': encodeURIComponent(name),
        });
        expect(request.postDataBuffer()).toEqual(bytes);
        assets.push(asset);
        return route.fulfill({ status: 201, json: asset });
      }
      if (path === `/api/assets/${id}`) return route.fulfill({ contentType: asset.type, body: bytes });
      if (path === '/api/assets') return route.fulfill({ json: assets });
      if (path === '/api/project' && request.method() === 'PUT') {
        const { project, revision } = request.postDataJSON();
        expect(request.headers().authorization).toBe('Bearer qa-session');
        expect(revision).toBe(state.revision);
        state = { revision: revision + 1, project, activity: [] };
      }
      return route.fulfill({ json: state });
    });

    await page.goto(mockOrigin);
    await expect(page.locator('#status')).toHaveText('Saved · r0');
    await page.locator('#files').setInputFiles({ name, mimeType: 'audio/wav', buffer: bytes });
    await expect(page.locator('#status')).toHaveText('Saved · r1');
    expect(state.project.tracks).toHaveLength(1);
    expect(state.project.tracks[0].clips).toHaveLength(1);
    expect(state.project.tracks[0].clips[0]).toMatchObject({ asset: id, name, start: 0, offset: 0, duration: 0.75 });

    await page.reload();
    await expect(page.locator('#status')).toHaveText('Saved · r1');
    await expect(page.locator('#assets').getByRole('button', { name })).toBeVisible();
    await expect(page.locator('.clip').getByText(name, { exact: true })).toBeVisible();
    await expect.poll(() => page.locator('.wave').evaluate(canvas =>
      canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0),
    )).toBe(true);
    expect(errors).toEqual([]);
  });

  test('reloads the winning revision after a conflict and sends the next edit against it', async ({ page }) => {
    let state = { revision: 3, project: emptyProject(), activity: [] };
    const writes = [];
    await serveStudio(page, async (route, path) => {
      if (path === '/api/assets') return route.fulfill({ json: [] });
      if (route.request().method() !== 'PUT') return route.fulfill({ json: state });
      const write = route.request().postDataJSON();
      writes.push(write);
      if (writes.length === 1) {
        state = { revision: 4, project: emptyProject('Winning edit'), activity: [] };
        return route.fulfill({ status: 409, json: { error: 'Revision conflict' } });
      }
      if (write.revision !== state.revision) {
        return route.fulfill({ status: 409, json: { error: 'Unexpected revision' } });
      }
      state = { revision: 5, project: write.project, activity: [] };
      return route.fulfill({ json: state });
    });

    await page.goto(mockOrigin);
    await expect(page.locator('#status')).toHaveText('Saved · r3');
    await page.locator('#newTrack').click();
    await expect(page.getByRole('alert')).toHaveText('Revision conflict');
    await expect(page.locator('#status')).toHaveText('Saved · r4');
    await expect(page.locator('#project')).toHaveText('Winning edit');
    await expect(page.locator('.track-row')).toHaveCount(0);

    await page.locator('#newTrack').click();
    await expect(page.locator('#status')).toHaveText('Saved · r5');
    await expect(page.locator('.track-row')).toHaveCount(1);
    expect(writes.map(write => write.revision)).toEqual([3, 4]);
    expect(state.project.name).toBe('Winning edit');
  });
});

async function serveStudio(page, api) {
  const staticTypes = new Map([
    ['/', 'text/html'], ['/studio.css', 'text/css'], ['/layout.css', 'text/css'],
    ['/app.js', 'text/javascript'], ['/engine.js', 'text/javascript'],
    ['/release.css', 'text/css'], ...['delivery','editor-tools','library-tools','piano-tools','picture-tools','portable','render-project','routing','studio-help','starter','media-repair','project-shelf','audio-cache','sample-catalogue','loudness'].map(name=>[`/${name}.js`,'text/javascript']),
    ['/formats.js', 'text/javascript'], ['/peaks.js', 'text/javascript'], ['/video.js', 'text/javascript'],
  ]);
  await page.route(`${mockOrigin}/**`, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session') return route.fulfill({ json: { token: 'qa-session' } });
    if (path === '/api/events') return route.fulfill({ status: 204 });
    if (path.startsWith('/api/')) return api(route, path);
    if (!staticTypes.has(path)) return route.fulfill({ status: 404 });
    const file = path === '/' ? 'index.html' : path.slice(1);
    const body = await readFile(new URL(`public/${file}`, studio));
    return route.fulfill({ contentType: staticTypes.get(path), body });
  });
}
