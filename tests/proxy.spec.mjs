import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { pictureSourceUrl } from '../public/picture-tools.js';

test('picture proxy is opt-in, bounded, project-scoped, and leaves source audio intact', async ({ request }, info) => {
  const id = 'a'.repeat(64);
  expect(pictureSourceUrl(id, { search: '' })).toBe(`/api/assets/${id}`);
  expect(pictureSourceUrl(id, { search: '?pictureProxy=1' })).toBe(`/api/assets/${id}/picture-proxy`);
  expect(pictureSourceUrl(id, { search: '?pictureProxy=true' })).toBe(`/api/assets/${id}`);

  const sourcePath = info.outputPath('source.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i',
    'testsrc2=size=320x180:rate=24', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', '1.5', '-c:v', 'libx264', '-threads', '1', '-pix_fmt', 'yuv420p', '-c:a', 'aac', sourcePath]);
  const original = await readFile(sourcePath);
  const session = await (await request.get('/api/session')).json();
  const upload = await request.post('/api/assets', { data: original, headers: {
    Authorization: `Bearer ${session.token}`, 'X-Filename': 'proxy-source.mp4', 'Content-Type': 'video/mp4',
  } });
  expect(upload.status()).toBe(201);
  const asset = await upload.json();

  const unavailable = await request.get(`/api/assets/${asset.id}/picture-proxy`);
  expect(unavailable.status()).toBe(404);
  const state = await (await request.get('/api/project')).json();
  const update = await request.put('/api/project', { headers: { Authorization: `Bearer ${session.token}` }, data: {
    revision: state.revision, label: 'Set proxy fixture',
    project: { ...state.project, video: { asset: asset.id, start: 0, duration: 1.5 }, duration: 1.5 },
  } });
  expect(update.status()).toBe(200);

  const proxyResponse = await request.get(`/api/assets/${asset.id}/picture-proxy`);
  expect(proxyResponse.status()).toBe(200);
  expect(proxyResponse.headers()['content-type']).toContain('video/mp4');
  expect(proxyResponse.headers()['x-picture-proxy']).toBe('generated');
  const proxyPath = info.outputPath('picture-proxy.mp4');
  await writeFile(proxyPath, await proxyResponse.body());
  const streams = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', proxyPath])).streams;
  expect(streams.some(stream => stream.codec_type === 'video')).toBe(true);
  expect(streams.some(stream => stream.codec_type === 'audio')).toBe(false);

  const cached = await request.get(`/api/assets/${asset.id}/picture-proxy`);
  expect(cached.status()).toBe(200);
  expect(cached.headers()['x-picture-proxy']).toBe('cached');
  const servedOriginal = await request.get(`/api/assets/${asset.id}`);
  expect(await servedOriginal.body()).toEqual(original);
  const sourceAudio = await request.post(`/api/delivery?format=wav&mode=source&asset=${asset.id}`, {
    headers: { Authorization: `Bearer ${session.token}` },
  });
  expect(sourceAudio.status()).toBe(200);
  expect(sourceAudio.headers()['content-type']).toContain('audio/wav');
});
