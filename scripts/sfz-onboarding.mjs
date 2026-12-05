import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { realpath, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';

export const SFZ_LIMITS = Object.freeze({ sfzBytes: 1_048_576, sourceBytes: 32 * 1024 * 1024, totalBytes: 256 * 1024 * 1024, regions: 128 });
const audioTypes = Object.freeze({
  '.wav': 'audio/wav', '.wave': 'audio/wav', '.aif': 'audio/aiff', '.aiff': 'audio/aiff',
  '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
});

function assert(condition, message) { if (!condition) throw new Error(message); }
function within(root, path) { const rel = relative(root, path); return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); }

function uncomment(line) {
  let quote = '', escaped = false;
  for (let i = 0; i < line.length - 1; i++) {
    const c = line[i];
    if (escaped) { escaped = false; continue; }
    if (quote && c === '\\') { escaped = true; continue; }
    if (c === '"' || c === "'") { if (!quote) quote = c; else if (quote === c) quote = ''; continue; }
    if (!quote && c === '/' && line[i + 1] === '/') return line.slice(0, i);
  }
  return line;
}

function tokens(line) {
  const result = [];
  let token = '', quote = '', escaped = false;
  for (const c of line) {
    if (escaped) { token += c; escaped = false; continue; }
    if (quote && c === '\\') { escaped = true; continue; }
    if (c === '"' || c === "'") { if (!quote) quote = c; else if (quote === c) quote = ''; else token += c; continue; }
    if (!quote && /\s/.test(c)) { if (token) result.push(token), token = ''; continue; }
    token += c;
  }
  assert(!quote, 'Unclosed quoted value in SFZ');
  if (token) result.push(token);
  return result;
}

function parseSfz(text) {
  let global = {}, group = {}, current = null, section = '';
  const regions = [];
  for (const raw of text.split(/\r?\n/)) {
    for (const token of tokens(uncomment(raw))) {
      const header = /^<([a-zA-Z]+)>$/.exec(token);
      if (header) {
        section = header[1].toLowerCase();
        if (section === 'global') { global = {}; group = {}; current = null; }
        else if (section === 'group') { group = { ...global }; current = null; }
        else if (section === 'region') {
          assert(regions.length < SFZ_LIMITS.regions, `SFZ exceeds ${SFZ_LIMITS.regions} regions`);
          current = { ...global, ...group };
          regions.push(current);
        } else current = null;
        continue;
      }
      const pair = /^([a-zA-Z][\w]*)=(.*)$/.exec(token);
      if (!pair) continue;
      if (section === 'global') global[pair[1].toLowerCase()] = pair[2];
      else if (section === 'group') group[pair[1].toLowerCase()] = pair[2];
      else if (section === 'region' && current) current[pair[1].toLowerCase()] = pair[2];
    }
  }
  assert(regions.length > 0, 'SFZ has no <region> entries');
  return regions.map((region, index) => {
    assert(typeof region.sample === 'string' && region.sample.length > 0, `Region ${index + 1} has no sample= path`);
    const integer = (key, fallback, max = 127) => {
      if (region[key] === undefined) return fallback;
      assert(/^\d+$/.test(region[key]), `Region ${index + 1} ${key} must be an integer from 0 to ${max}`);
      const value = Number(region[key]);
      assert(value >= 0 && value <= max, `Region ${index + 1} ${key} must be an integer from 0 to ${max}`);
      return value;
    };
    const key = integer('key', undefined);
    const low = integer('lokey', key ?? 0), high = integer('hikey', key ?? 127);
    const root = integer('pitch_keycenter', key ?? Math.round((low + high) / 2));
    assert(low <= high, `Region ${index + 1} has lokey above hikey`);
    const velocityLow = integer('lovel', 1), velocityHigh = integer('hivel', 127);
    assert(velocityLow <= velocityHigh, `Region ${index + 1} has lovel above hivel`);
    const articulation = region.articulation ?? region.art;
    if (articulation !== undefined) assert(/^[a-z][a-z0-9_-]{0,31}$/i.test(articulation), `Region ${index + 1} articulation is invalid`);
    return { sample: region.sample, low, high, root, velocityLow: (velocityLow - 1) / 126, velocityHigh: (velocityHigh - 1) / 126, ...(articulation ? { articulation: articulation.toLowerCase() } : {}), index };
  });
}

async function checkedPackFile(packRoot, relativeName, role) {
  assert(typeof relativeName === 'string' && relativeName.length > 0, `${role} path is empty`);
  assert(!relativeName.includes('\0') && !isAbsolute(relativeName) && !/^[a-zA-Z]:/.test(relativeName), `${role} path must be relative to the selected pack`);
  const segments = relativeName.replaceAll('\\', '/').split('/');
  assert(!segments.includes('..'), `${role} path may not contain '..'`);
  const candidate = resolve(packRoot, ...segments);
  assert(within(packRoot, candidate), `${role} path escapes the selected pack`);
  let real;
  try { real = await realpath(candidate); } catch (error) { throw new Error(`${role} file not found: ${relativeName}`, { cause: error }); }
  assert(within(packRoot, real), `${role} reference resolves outside the selected pack`);
  const info = await stat(real);
  assert(info.isFile() && info.size > 0, `${role} must be a nonempty regular file: ${relativeName}`);
  return { real, info, packPath: relative(packRoot, real).split(sep).join('/') };
}

/** Read a restricted SFZ pack and prepare a bank manifest without changing its samples. */
export async function prepareSfzPack(packDirectory, sfzFile, bankName) {
  const root = await realpath(packDirectory);
  const sfz = await checkedPackFile(root, sfzFile, 'SFZ');
  assert(sfz.info.size <= SFZ_LIMITS.sfzBytes, `SFZ exceeds ${SFZ_LIMITS.sfzBytes} bytes`);
  const regions = parseSfz(await readFile(sfz.real, 'utf8'));
  const sourcesByPath = new Map();
  const resolvedRegions = [];
  let totalBytes = 0;
  for (const region of regions) {
    const source = await checkedPackFile(root, region.sample, `Region ${region.index + 1} sample`);
    const type = audioTypes[extname(source.real).toLowerCase()];
    assert(type, `Unsupported sample type: ${region.sample}`);
    if (!sourcesByPath.has(source.packPath)) {
      assert(source.info.size <= SFZ_LIMITS.sourceBytes, `Sample exceeds ${SFZ_LIMITS.sourceBytes} bytes: ${region.sample}`);
      totalBytes += source.info.size;
      assert(totalBytes <= SFZ_LIMITS.totalBytes, `Pack samples exceed ${SFZ_LIMITS.totalBytes} bytes`);
      const hash = createHash('sha256');
      for await (const chunk of (await openAsBlob(source.real, { type })).stream()) hash.update(chunk);
      sourcesByPath.set(source.packPath, { file: source.packPath, name: source.packPath.split('/').at(-1), sha256: hash.digest('hex'), type, size: source.info.size, real: source.real });
    }
    resolvedRegions.push({ ...region, source: sourcesByPath.get(source.packPath) });
  }
  assert(typeof bankName === 'string' && bankName.trim().length > 0 && bankName.length <= 80, 'Bank name must be 1–80 characters');
  const zones = new Set();
  const sampleMap = resolvedRegions.map(region => {
    const key = [region.root,region.low,region.high,region.velocityLow,region.velocityHigh,region.articulation ?? ''].join(':');
    assert(!zones.has(key), `Multiple SFZ regions define the same sample zone at root key ${region.root}`);
    zones.add(key);
    return { name: region.source.name, pitch: region.root, lowPitch: region.low, highPitch: region.high,
      velocityLow: region.velocityLow, velocityHigh: region.velocityHigh,
      ...(region.articulation ? { articulation: region.articulation } : {}), asset: region.source.sha256 };
  });
  const sources = [...sourcesByPath.values()].map(({ real, ...row }) => row);
  const bank = { [bankName.trim()]: sampleMap };
  const track = { kind: 'midi', instrument: 'sample', sampleBank: bankName.trim(), sampleMap };
  return { bankName: bankName.trim(), bank, track, sources, regions: resolvedRegions.map(({ sample, low, high, root, velocityLow, velocityHigh, articulation, source }) => ({ sample: source.file, low, high, root, velocityLow, velocityHigh, ...(articulation ? { articulation } : {}), asset: source.sha256 })) };
}

/** Upload prepared source files to the local Studio API using the normal asset registry. */
export async function installSfzPack(prepared, packDirectory, origin = `http://127.0.0.1:${process.env.PORT || 4317}`) {
  const root = await realpath(packDirectory);
  const session = await fetch(`${origin}/api/session`);
  assert(session.ok, `Studio session unavailable: HTTP ${session.status}`);
  const { token } = await session.json();
  assert(typeof token === 'string' && token.length > 0, 'Studio session did not provide an upload token');
  for (const source of prepared.sources) {
    const checked = await checkedPackFile(root, source.file, 'Sample');
    assert(checked.info.size === source.size, `Sample changed after preparation: ${source.file}`);
    const blob = await openAsBlob(checked.real, { type: source.type });
    const response = await fetch(`${origin}/api/assets`, {
      method: 'POST', body: blob,
      headers: { Authorization: `Bearer ${token}`, 'X-Filename': encodeURIComponent(source.name), 'Content-Type': source.type },
    });
    const result = await response.json();
    assert(response.ok && result.id === source.sha256, `Could not register ${source.file}: ${result.error ?? `HTTP ${response.status}`}`);
  }
  return prepared;
}

export async function writeSfzManifests(packDirectory, prepared) {
  const root = await realpath(packDirectory);
  await writeFile(resolve(root, 'manifest.json'), `${JSON.stringify({ name: prepared.bankName, sources: prepared.sources.map(({ file, name, sha256, type, size }) => ({ file, name, sha256, type, size })) }, null, 2)}\n`, { flag: 'wx' });
  await writeFile(resolve(root, 'instruments.json'), `${JSON.stringify(prepared.bank, null, 2)}\n`, { flag: 'wx' });
  return { manifest: resolve(root, 'manifest.json'), instruments: resolve(root, 'instruments.json') };
}
