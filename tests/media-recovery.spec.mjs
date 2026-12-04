import { test, expect } from '@playwright/test';
import { mkdir, readFile, rename, rmdir, symlink, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';

for (const method of ['GET', 'HEAD']) {
  test(`${method} detects and recovers missing registered media`, async ({ request }) => {
    const { token } = await (await request.get('/api/session')).json();
    const bytes = Buffer.from(`isolated media recovery fixture for ${method}`);
    const upload = () => request.post('/api/assets', { data: bytes, headers: {
      Authorization: `Bearer ${token}`, 'X-Filename': 'missing-recording.wav', 'Content-Type': 'audio/wav',
    } });
    const added = await upload();
    expect(added.status()).toBe(201);
    const { id } = await added.json();
    const url = `/api/assets/${id}`;
    const read = headers => request.fetch(url, { method, headers });
    const intact = await read({});
    expect(intact.status()).toBe(200);
    expect(Number(intact.headers()['content-length'])).toBe(bytes.length);
    if (method === 'GET') expect(await intact.body()).toEqual(bytes);
    expect((await read({ Range: 'bytes=0-3' })).status()).toBe(206);
    const file = join(process.env.CINESCORE_QA_RUNTIME, '.runtime', 'assets', id);
    await rename(file, `${file}.test-backup`);
    const missing = await read({});
    expect(missing.status()).toBe(404);
    if (method === 'GET') expect((await missing.json()).error).toMatch(/re-import the original/i);
    expect((await read({ Range: 'bytes=0-3' })).status()).toBe(404);
    const delivery = await request.post(`/api/delivery?format=wav&mode=source&asset=${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(delivery.status()).toBe(404);
    expect((await delivery.json()).error).toMatch(/re-import the original/i);
    await writeFile(file, 'truncated');
    expect((await read({})).status()).toBe(422);
    expect((await upload()).status()).toBe(201);
    expect((await read({})).status()).toBe(200);
    await writeFile(file, Buffer.alloc(bytes.length));
    const imports = await Promise.all([upload(), upload()]);
    for (const response of imports) {
      expect(response.status()).toBe(201);
      expect((await response.json()).id).toBe(id);
    }
    expect(await readFile(file)).toEqual(bytes);
    await unlink(file);
    await mkdir(file);
    const blocked = await upload();
    expect(blocked.status()).toBe(422);
    expect((await blocked.json()).error).toMatch(/blocked by a folder/i);
    await rmdir(file);
    expect((await upload()).status()).toBe(201);

    // An incorrect local restore can leave an asset slot pointing to itself.
    await unlink(file);
    await symlink(id, file);
    const damaged = await read({});
    expect(damaged.status()).toBe(422);
    if (method === 'GET') expect((await damaged.json()).error).toMatch(/re-import the original/i);
    expect((await read({ Range: 'bytes=0-3' })).status()).toBe(422);
    const damagedDelivery = await request.post(`/api/delivery?format=wav&mode=source&asset=${id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(damagedDelivery.status()).toBe(422);
    expect((await damagedDelivery.json()).error).toMatch(/re-import the original/i);
    expect((await upload()).status()).toBe(201);
    const recovered = await read({ Range: 'bytes=0-3' });
    expect(recovered.status()).toBe(206);
    expect(recovered.headers()['content-range']).toBe(`bytes 0-3/${bytes.length}`);
    if (method === 'GET') expect(await recovered.body()).toEqual(bytes.subarray(0, 4));
  });
}
