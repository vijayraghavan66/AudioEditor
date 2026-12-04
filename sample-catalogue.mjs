import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { link, lstat, mkdir, open, readdir, realpath, unlink } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';

const audio = new Set(['.wav','.mp3','.aif','.aiff','.flac','.ogg','.opus','.m4a','.aac']);
const types = { '.wav':'audio/wav','.mp3':'audio/mpeg','.aif':'audio/aiff','.aiff':'audio/aiff','.flac':'audio/flac','.ogg':'audio/ogg','.opus':'audio/ogg','.m4a':'audio/mp4','.aac':'audio/aac' };
const hiddenOrExcluded = name => name.startsWith('.') || /^(downloads?|downloaded|node_modules)$/i.test(name);
const within = (base, item) => item === base || item.startsWith(base + sep);

export function createSampleCatalogue({ root, assetDir, registerAsset, pageMax = 100 }) {
  const catalogueRoot = resolve(root);
  let cached, refreshed=0, pending;
  async function scan() {
    const base = await realpath(catalogueRoot).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (!base) return [];
    if ((await lstat(catalogueRoot)).isSymbolicLink()) return [];
    const entries = [];
    async function walk(dir, relative = '') {
      let names;
      try { names = await readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code === 'ENOENT') return; throw e; }
      names.sort((a,b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const entry of names) {
        if (hiddenOrExcluded(entry.name)) continue;
        const abs = resolve(dir, entry.name);
        const info = await lstat(abs);
        if (info.isSymbolicLink()) continue;
        const rel = relative ? `${relative}/${entry.name}` : entry.name;
        if (info.isDirectory()) { await walk(abs, rel); continue; }
        if (!info.isFile() || !audio.has(extname(entry.name).toLowerCase())) continue;
        const real = await realpath(abs);
        if (!within(base, real)) continue;
        const id = createHash('sha256').update(rel).digest('hex');
        entries.push({ id, name: entry.name, size: info.size, type: types[extname(entry.name).toLowerCase()], provenance: rel });
      }
    }
    await walk(base);
    return entries;
  }
  function index() {
    if (cached && Date.now()-refreshed < 30000) return Promise.resolve(cached);
    return pending ??= scan().then(entries => {
      refreshed=Date.now(); return cached={entries, ids:new Map(entries.map(item=>[item.id,item]))};
    }).finally(()=>{pending=null;});
  }
  async function find(id) { return (await index()).ids.get(id) ?? null; }
  async function openSource(item) {
    try {
      const base=await realpath(catalogueRoot), source=resolve(base,item.provenance);
      if ((await lstat(catalogueRoot)).isSymbolicLink() || await realpath(source)!==source) return null;
      return await open(source,constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    } catch (error) { if (['ENOENT','ELOOP','ENOTDIR'].includes(error.code)) return null; throw error; }
  }
  return {
    async list({ q = '', page = 1, limit = 30 } = {}) {
      const {entries:all} = await index();
      const needle = String(q).trim().toLocaleLowerCase();
      const filtered = needle ? all.filter(x => `${x.name} ${x.provenance}`.toLocaleLowerCase().includes(needle)) : all;
      const size = Math.min(pageMax, Math.max(1, Number(limit) || 30));
      const current = Math.max(1, Number(page) || 1);
      return { items: filtered.slice((current-1)*size, current*size), page: current, limit: size, total: filtered.length };
    },
    async preview(id) {
      const item = await find(id);
      if (!item) return null;
      const handle = await openSource(item);
      if (!handle) return null;
      const info = await handle.stat();
      if (!info.isFile()) { await handle.close(); return null; }
      return { item: { ...item, size: info.size }, handle };
    },
    async import(id) {
      const item = await find(id);
      if (!item) return null;
      await mkdir(assetDir, { recursive: true, mode: 0o700 });
      const input = await openSource(item);
      if (!input) return null;
      const before = await input.stat();
      if (!before.isFile()) { await input.close(); return null; }
      const temp = resolve(assetDir, `.sample-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
      const out = await open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600).catch(async error=>{await input.close();throw error;});
      const hash = createHash('sha256');
      let size = 0;
      try {
        for await (const chunk of input.createReadStream({ autoClose: false })) {
          size += chunk.length;
          if (size > 512 * 1024 * 1024) throw new Error('Sample exceeds the managed asset size limit');
          hash.update(chunk); await out.writeFile(chunk);
        }
        await out.sync();
      } catch (error) {
        await out.close(); await input.close(); await unlink(temp).catch(() => {}); throw error;
      }
      await out.close(); await input.close();
      const assetId = hash.digest('hex');
      const dest = resolve(assetDir, assetId);
      try { await link(temp, dest); } catch (e) { if (e.code !== 'EEXIST') throw e; await unlink(temp); }
      await unlink(temp).catch(e => { if (e.code !== 'ENOENT') throw e; });
      const stat = await lstat(dest);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Managed sample asset is invalid');
      const asset = registerAsset({ id: assetId, name: item.name, size: stat.size, type: item.type });
      return { ...asset, provenance: item.provenance };
    },
  };
}
