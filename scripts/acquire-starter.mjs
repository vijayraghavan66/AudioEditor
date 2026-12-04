import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packs = {
  'vsco-ce': ['starter-sample-provenance.json', 'sgossner/VSCO-2-CE/440300901dfe9275fd84e0b7763af1f8443ae62e/'],
  vcsl: ['vcsl-sample-provenance.json', 'sgossner/VCSL/b6e6ac82d22248edee98a0bde185eb9ef6d439ad/'],
};
const limit = 32 * 1024 * 1024;

for (const [pack, [manifestName, prefix]] of Object.entries(packs)) {
  const dir = fileURLToPath(new URL(`../samples/cinescore-starter/${pack}/`, import.meta.url));
  const text = await readFile(new URL(`../reports/${manifestName}`, import.meta.url), 'utf8');
  const { sources } = JSON.parse(text);
  await mkdir(dir, { recursive: true });
  const temporary = await mkdtemp(join(dir, '.download-'));
  try {
    for (const { file, source, sha256, license } of sources) {
      const url = new URL(source);
      if (!/^[\w]+\.wav$/.test(file) || !/^[a-f0-9]{64}$/.test(sha256) || license !== 'CC0-1.0' ||
          url.origin !== 'https://raw.githubusercontent.com' || !url.pathname.startsWith(`/${prefix}`) ||
          decodeURIComponent(url.pathname.split('/').at(-1)) !== file) throw Error(`Invalid source metadata: ${file}`);
      const dest = join(dir, file);
      const existing = await readFile(dest).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (existing) {
        if (createHash('sha256').update(existing).digest('hex') !== sha256) throw Error(`Existing file differs from the pinned recording: ${pack}/${file}. Move it aside before retrying.`);
        continue;
      }
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) });
      if (!response.ok || !response.body) throw Error(`Could not download ${pack}/${file}: HTTP ${response.status}`);
      const chunks = [];
      let bytes = 0;
      const hash = createHash('sha256');
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > limit) throw Error(`Recording exceeds the download limit: ${file}`);
        hash.update(chunk);
        chunks.push(chunk);
      }
      if (hash.digest('hex') !== sha256) throw Error(`Checksum mismatch: ${pack}/${file}`);
      await writeFile(join(temporary, file), Buffer.concat(chunks, bytes), { flag: 'wx' });
      // Exclusive copy via hard link: a concurrent download cannot overwrite the destination.
      await link(join(temporary, file), dest);
    }
    await writeFile(join(temporary, 'manifest.json'), text, { flag: 'wx' });
    await rename(join(temporary, 'manifest.json'), join(dir, 'manifest.json'));
    console.log(`Verified ${sources.length} ${pack} recordings`);
  } finally {
    await rm(temporary, { recursive: true });
  }
}
