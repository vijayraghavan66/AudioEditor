import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync } from 'node:fs';
import { link, lstat, mkdtemp, open, realpath, rename, rm, stat, unlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = resolve(root, 'public');
const runtimeDir = resolve(root, '.runtime');
const assetDir = resolve(runtimeDir, 'assets');
const token = randomBytes(32).toString('hex');
const authorization = Buffer.from(`Bearer ${token}`);
const assetId = /^[a-f0-9]{64}$/;
const projectLimit = 8 * 1024 * 1024;
const assetLimit = 512 * 1024 * 1024;
const storageDenied = error => ['EACCES', 'EPERM', 'EROFS'].includes(error.code);
const deliveryTimeout = 120_000;
const deliverySlots = 2;

mkdirSync(assetDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(resolve(runtimeDir, 'studio.sqlite'));
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS project (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    revision INTEGER NOT NULL,
    json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS activity (
    revision INTEGER PRIMARY KEY,
    label TEXT NOT NULL,
    actor TEXT NOT NULL,
    time TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_history (
    revision INTEGER PRIMARY KEY,
    json TEXT NOT NULL,
    label TEXT NOT NULL,
    actor TEXT NOT NULL,
    time TEXT
  );
  CREATE TABLE IF NOT EXISTS project_shelf (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    revision INTEGER NOT NULL REFERENCES project_history(revision)
  );
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    type TEXT NOT NULL
  );
`);

const getProject = db.prepare('SELECT revision, json FROM project WHERE singleton = 1');
const getActivity = db.prepare('SELECT revision, label, actor, time FROM activity ORDER BY revision DESC LIMIT 100');
const getAsset = db.prepare('SELECT id, name, size, type FROM assets WHERE id = ?');
const getAssets = db.prepare('SELECT id, name, size, type FROM assets ORDER BY rowid');
const insertAsset = db.prepare('INSERT OR IGNORE INTO assets (id, name, size, type) VALUES (?, ?, ?, ?)');
const updateProject = db.prepare('UPDATE project SET revision = ?, json = ? WHERE singleton = 1');
const addActivity = db.prepare('INSERT INTO activity VALUES (?, ?, ?, ?)');
const addRevision = db.prepare('INSERT INTO project_history VALUES (?, ?, ?, ?, ?)');
const getHistory = db.prepare(`
  SELECT revision, label, actor, time, json_extract(json, '$.name') AS name
  FROM project_history ORDER BY revision DESC
`);
const getRevision = db.prepare('SELECT revision, label, actor, time, json FROM project_history WHERE revision = ?');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function transaction(work, mode = 'IMMEDIATE') {
  db.exec(`BEGIN ${mode}`);
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function snapshot() {
  const { revision, json } = getProject.get();
  return { revision, project: JSON.parse(json), activity: getActivity.all() };
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max = 256) => typeof value === 'string' && value.length <= max;
const name = value => string(value) && value.trim().length !== 0;
const number = (value, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isFinite(value) && value >= min && value <= max;
const positive = value => value > 0 && number(value);
const bool = value => typeof value === 'boolean';

function check(condition, field) {
  if (!condition) throw new HttpError(400, `Invalid ${field}`);
}

function collection(items, field, validate) {
  check(Array.isArray(items), field);
  const ids = new Set();
  for (const [index, item] of items.entries()) {
    const path = `${field}[${index}]`;
    check(record(item), path);
    check(name(item.id) && !ids.has(item.id), `${path}.id`);
    ids.add(item.id);
    validate(item, path);
  }
}

function validateProject(project) {
  check(record(project), 'project');
  for (const field of ['name', 'key']) check(name(project[field]), field);
  for (const field of ['bpm', 'fps']) check(positive(project[field]), field);
  for (const field of ['master', 'duration']) check(number(project[field]), field);

  const referenced = new Set();
  function reference(id, path) {
    check(typeof id === 'string' && assetId.test(id), path);
    referenced.add(id);
  }

  const busIds = new Set();
  if (project.buses !== undefined) collection(project.buses, 'buses', (bus, path) => {
    check(name(bus.name) && number(bus.gain,0,4) && number(bus.pan,-1,1) && bool(bus.mute), path);
    if (bus.fx !== undefined) validateEffects(bus.fx, `${path}.fx`);
    busIds.add(bus.id);
  });
  const trackIds = new Set(Array.isArray(project.tracks) ? project.tracks.map(t=>t?.id) : []);
  collection(project.tracks, 'tracks', (track, path) => {
    if (track.bus != null) check(busIds.has(track.bus), `${path}.bus`);
    if (track.duck != null) check(record(track.duck) && track.duck.source!==track.id && trackIds.has(track.duck.source) && number(track.duck.amount,0,1), `${path}.duck`);
    if (track.automation !== undefined) {
      check(record(track.automation), `${path}.automation`);
      for (const [key,min,max] of [['gain',0,4],['pan',-1,1]]) if (track.automation[key] !== undefined) {
        const points=track.automation[key];
        check(Array.isArray(points) && points.length<=10000 && points.every((pt,i)=>record(pt) && number(pt.time,0,86400) && number(pt.value,min,max) && (!i||pt.time>points[i-1].time)),`${path}.automation.${key}`);
      }
    }

    check(name(track.name), `${path}.name`);
    check(name(track.color) && /^[#a-z0-9(),.%+ /-]+$/i.test(track.color), `${path}.color`);
    check(number(track.gain), `${path}.gain`);
    check(number(track.pan, -1, 1), `${path}.pan`);
    check(bool(track.mute) && bool(track.solo), `${path}.mute/solo`);
    check(track.kind === undefined || track.kind === 'audio' || track.kind === 'midi', `${path}.kind`);
    if (track.fx !== undefined) validateEffects(track.fx, `${path}.fx`);

    collection(track.clips, `${path}.clips`, (clip, clipPath) => {
      check(name(clip.name), `${clipPath}.name`);
      reference(clip.asset, `${clipPath}.asset`);
      for (const field of ['start', 'offset', 'gain']) check(number(clip[field]), `${clipPath}.${field}`);
      check(positive(clip.duration), `${clipPath}.duration`);
      for (const field of ['fadeIn', 'fadeOut']) check(number(clip[field], 0, clip.duration), `${clipPath}.${field}`);
    });

    if (track.kind === 'midi') {
      check(['sine', 'triangle', 'square', 'sawtooth', 'sample'].includes(track.instrument), `${path}.instrument`);
      if (track.instrument==='sample') {
        check(Array.isArray(track.sampleMap)&&track.sampleMap.length>0&&track.sampleMap.length<=128,`${path}.sampleMap`);
        const roots=new Set();
        for(const zone of track.sampleMap){check(record(zone)&&Number.isInteger(zone.pitch)&&number(zone.pitch,0,127)&&!roots.has(zone.pitch),`${path}.sampleMap pitch`);roots.add(zone.pitch);reference(zone.asset,`${path}.sampleMap asset`);check(getAsset.get(zone.asset)?.type.startsWith('audio/'),`${path}.sampleMap audio`);}
      }
      collection(track.notes, `${path}.notes`, (note, notePath) => {
        check(Number.isInteger(note.pitch) && number(note.pitch, 0, 127), `${notePath}.pitch`);
        check(number(note.start) && positive(note.duration), `${notePath}.timing`);
        check(number(note.velocity, 0, 1), `${notePath}.velocity`);
      });
    }
  });

  collection(project.markers, 'markers', (marker, path) => {
    check(name(marker.name) && number(marker.time), path);
  });
  if (project.loop !== null) {
    check(record(project.loop) && number(project.loop.start) && number(project.loop.end)
      && project.loop.start < project.loop.end, 'loop');
  }
  if (project.video !== null) {
    check(record(project.video) && number(project.video.start), 'video');
    reference(project.video.asset, 'video.asset');
    if (project.video.duration !== undefined) check(positive(project.video.duration), 'video.duration');
  }
  for (const id of referenced) check(getAsset.get(id), `asset reference ${id}`);
}

function validateEffects(effects, path) {
  function settings(value) {
    return record(value) && Object.values(value).every(
      param => param === null || bool(param) || string(param) || Number.isFinite(param)
    ) && (value.bypass === undefined || bool(value.bypass))
      && (value.enabled === undefined || bool(value.enabled));
  }
  const effect = value => settings(value) && name(value.type);

  if (Array.isArray(effects)) check(effects.every(effect), path);
  else if (record(effects) && effects.type === undefined) {
    check(Object.values(effects).every(value =>
      value === null || bool(value) || Number.isFinite(value) || settings(value)), path);
  } else check(effect(effects), path);
}

function seedProject() {
  let seed;
  try {
    seed = JSON.parse(readFileSync(resolve(runtimeDir, 'seed.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {
      name: 'Untitled Project', bpm: 120, key: 'C major', fps: 24,
      tracks: [], markers: [], loop: null, master: 1, video: null, duration: 0,
    };
  }
  return record(seed) && Object.hasOwn(seed, 'project') ? seed.project : seed;
}

transaction(() => {
  const current = getProject.get();
  if (current) {
    // Older databases only contain one project snapshot, even when they have activity for earlier saves.
    db.prepare(`
      INSERT OR IGNORE INTO project_history
      SELECT p.revision, p.json, COALESCE(a.label, ?), COALESCE(a.actor, 'studio'), a.time
      FROM project p LEFT JOIN activity a ON a.revision = p.revision
    `).run(current.revision === 0 ? 'Initial project' : 'Existing project');
    return;
  }
  const project = seedProject();
  validateProject(project);
  const serialized = JSON.stringify(project);
  db.prepare('INSERT INTO project VALUES (1, 0, ?)').run(serialized);
  addRevision.run(0, serialized, 'Initial project', 'studio', new Date().toISOString());
});

const mediaTypes = {
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.aif': 'audio/aiff', '.aiff': 'audio/aiff',
  '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mid': 'audio/midi', '.midi': 'audio/midi', '.aac': 'audio/aac',
};
const staticTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

function bodyLimit(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'Request body too large');
}

async function readProjectUpdate(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Expected application/json');
  }
  bodyLimit(req, projectLimit);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > projectLimit) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function importMetadata(req) {
  const filename = decodePath(req.headers['x-filename'] ?? '');
  check(name(filename) && !/[\/\\\x00-\x1f\x7f]/.test(filename) && filename !== '.' && filename !== '..',
    'X-Filename');
  const declared = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  const type = declared === 'application/octet-stream' ? mediaTypes[extname(filename).toLowerCase()] : declared;
  if (type === 'application/json' && extname(filename).toLowerCase() === '.json') return { name: filename, type };
  if (!type || !/^(?:(?:audio|video)\/[a-z0-9][a-z0-9.+-]*|application\/(?:ogg|x-midi))$/.test(type)) {
    throw new HttpError(415, 'Expected an audio, video, or MIDI content type');
  }
  return { name: filename, type };
}

async function importAsset(req) {
  try { return await storeAsset(req); }
  catch (error) {
    if (storageDenied(error)) throw new HttpError(403, 'CineScore cannot write to the asset store. Check local folder permissions.');
    throw error;
  }
}

async function storeAsset(req) {
  const expected = req.headers['x-restore-asset'];
  const original = expected ? (assetId.test(expected) && getAsset.get(expected)) : null;
  if (expected !== undefined && !original) throw new HttpError(404, 'Asset to restore is not registered');
  const { name, type } = original ?? importMetadata(req);
  bodyLimit(req, assetLimit);
  const temporary = resolve(assetDir, `.upload-${randomBytes(16).toString('hex')}`);
  const hash = createHash('sha256');
  const file = await open(temporary, 'wx', 0o600);
  let size = 0;
  try {
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > assetLimit) throw new HttpError(413, 'Request body too large');
        hash.update(chunk);
        await file.writeFile(chunk);
      }
      check(size > 0, 'empty asset');
      await file.sync();
    } finally {
      await file.close();
    }
    const id = hash.digest('hex');
    if (original && id !== expected) throw new HttpError(422, 'This is not the original recording. No asset was changed.');
    const destination = resolve(assetDir, id);
    try {
      await link(temporary, destination);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await lstat(destination).catch(e => {
        if (e.code !== 'ENOENT') throw e;
        return null;
      });
      if (existing?.isDirectory()) {
        throw new HttpError(422, 'Asset storage is blocked by a folder. Move the folder out of the asset store, then re-import the original.');
      }
      // The upload's hash proves it is the original content. Atomic replacement
      // also repairs same-size corruption and never exposes a partial file.
      await rename(temporary, destination).catch(e => {
        if (e.code === 'EISDIR' || e.code === 'ENOTDIR') throw new HttpError(422, 'Asset storage is blocked by a folder. Move it and retry the import.');
        throw e;
      });
    }
    insertAsset.run(id, name, size, type);
    return getAsset.get(id);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

let activeDeliveries = 0;

function deliveryOptions(req) {
  const query = new URL(req.url, 'http://localhost').searchParams;
  const format = query.get('format');
  const mode = query.get('mode') ?? 'music';
  const offset = query.get('offset') ?? '0';
  check(format === 'mp3' || format === 'mp4' || format === 'wav', 'delivery format');
  check(['music', 'source', 'combined'].includes(mode), 'delivery mode');
  if(format==='wav')check(mode==='source' && Number(offset)===0,'source WAV extraction');
  check(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(offset) && number(Number(offset), 0, 86_400),
    'delivery offset (expected 0–86400 seconds)');

  const id = query.get('asset') || null;
  const needsAsset = format === 'mp4' || mode !== 'music';
  if (needsAsset || id) check(id && assetId.test(id), 'delivery asset (expected a SHA-256 ID)');
  const registered = id ? getAsset.get(id) : null;
  if (id && !registered) throw new HttpError(404, 'Delivery asset not found');
  return { format, mode, offset: Number(offset), asset: needsAsset ? resolve(assetDir, id) : null, assetSize: registered?.size };
}

async function receiveScore(req, file, required) {
  if (!required) {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (chunk.length) throw new HttpError(400, 'Source-only delivery requires an empty body');
    }
    return;
  }
  const handle = await open(file, 'wx', 0o600);
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > assetLimit) throw new HttpError(413, 'Rendered WAV exceeds the delivery size limit');
      await handle.writeFile(chunk);
    }
  } finally {
    await handle.close();
  }
  if (!size) throw new HttpError(400, 'A rendered WAV is required for music or combined delivery');
}

function deliveryArgs({ format, mode, offset, asset, transcode }, score, output) {
  const movie = format === 'mp4';
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-max_alloc', '134217728',
    '-filter_complex_threads', '2'];
  if (asset) args.push('-protocol_whitelist', 'file', '-format_whitelist',
    'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,aiff,flac,ogg,aac', '-threads', '2', '-i', asset);
  if (mode !== 'source') args.push('-protocol_whitelist', 'file', '-f', 'wav', '-threads', '2', '-i', score);

  const filters = [];
  if (mode !== 'music') {
    const delay = !movie && offset ? `,adelay=${Math.round(offset * 1000)}:all=1` : '';
    filters.push(`[0:a:0]aresample=async=1:first_pts=0${delay}[source]`);
  }
  if (mode !== 'source') {
    const index = asset ? 1 : 0;
    const trim = movie && offset ? `atrim=start=${offset.toFixed(6)},asetpts=PTS-STARTPTS` : 'anull';
    filters.push(`[${index}:a:0]${trim}[music]`);
  }
  let audio = `[${mode}]`;
  if (mode === 'combined') {
    filters.push('[source][music]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95:level=0:latency=1[mix]');
    audio = '[mix]';
  }
  if (movie) {
    filters.push(`${audio}apad[audio]`);
    audio = '[audio]';
    args.push('-map','0:V:0',...(transcode?['-c:v','libx264','-threads','2','-preset','fast','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-pix_fmt','yuv420p']:['-c:v','copy']),'-shortest','-movflags','+faststart');
  } else {
    args.push('-vn', '-ac', '2');
  }
  args.push('-filter_complex', filters.join(';'), '-map', audio, '-map_metadata', '-1', '-map_chapters', '-1',
    ...(format==='wav'?['-c:a','pcm_s24le','-ar','48000']:['-c:a',movie?'aac':'libmp3lame','-b:a','192k']), '-fs', String(assetLimit), '-f', format, output);
  return args;
}

function renderDelivery(options, score, output, directory, signal) {
  signal.throwIfAborted();
  return new Promise((done, fail) => {
    const child = spawn('ffmpeg', deliveryArgs(options, score, output), {
      cwd: directory, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let failure;
    const cancel = () => child.kill('SIGKILL');
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => {
      failure = new HttpError(504, 'FFmpeg delivery timed out');
      cancel();
    }, deliveryTimeout);
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-8192); });
    child.once('error', error => {
      failure ??= new HttpError(503, error.code === 'ENOENT' ? 'FFmpeg is unavailable' : 'Could not start FFmpeg');
    });
    child.once('close', code => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      if (failure || signal.aborted) return fail(failure ?? signal.reason);
      if (code === 0) return done();
      if (/(?:0:V:0|video).*matches no streams/i.test(stderr)) {
        return fail(new HttpError(422, 'The selected asset has no picture stream'));
      }
      if (/matches no streams|cannot find a matching stream/i.test(stderr) && options.mode !== 'music') {
        return fail(new HttpError(422, 'The selected asset has no source audio stream'));
      }
      if (/matches no streams|invalid start code|no .data. tag found|invalid.*wav/i.test(stderr)) {
        return fail(new HttpError(422, 'The rendered WAV is unreadable or has no audio stream'));
      }
      if (/not currently supported in container|could not find tag for codec/i.test(stderr)) {
        const error=new HttpError(422,'The picture codec cannot be copied into MP4');error.transcode=true;return fail(error);
      }
      fail(new HttpError(422, 'FFmpeg could not render this delivery. Check that the selected media is playable and the score is a valid WAV.'));
    });
  });
}

async function deliver(req, res) {
  const options = deliveryOptions(req);
  bodyLimit(req, assetLimit);
  if (activeDeliveries >= deliverySlots) throw new HttpError(503, 'Delivery is busy. Try again shortly.');
  activeDeliveries += 1;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  let directory;
  try {
    directory = await mkdtemp(resolve(runtimeDir, '.delivery-'));
    const score = resolve(directory, 'score.wav');
    const output = resolve(directory, `delivery.${options.format}`);
    if (options.asset) {
      try {
        const disk = await stat(options.asset);
        if (!disk.isFile() || disk.size !== options.assetSize) throw new HttpError(422, 'Asset file is damaged. Re-import the original file to restore it.');
      } catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes(error.code)) throw new HttpError(404, 'Asset file is missing. Re-import the original file to restore it.');
        if (storageDenied(error)) throw new HttpError(403, 'CineScore cannot read the asset. Check local file permissions.');
        throw error;
      }
    }
    await receiveScore(req, score, options.mode !== 'source');
    try { await renderDelivery(options, score, output, directory, controller.signal); }
    catch (error) {
      if(options.format!=='mp4'||!error.transcode)throw error;
      await rm(output,{force:true});
      await renderDelivery({...options,transcode:true},score,output,directory,controller.signal);
    }
    const { size } = await stat(output);
    if (size >= assetLimit) throw new HttpError(413, 'Delivery exceeds the output size limit');
    if (!size) throw new HttpError(422, 'FFmpeg produced an empty delivery');
    res.setHeader('Content-Disposition', `attachment; filename="delivery.${options.format}"`);
    await serveFile(req, res, output, size, options.format === 'mp4' ? 'video/mp4' : options.format==='wav'?'audio/wav':'audio/mpeg');
  } finally {
    activeDeliveries -= 1;
    res.removeListener('close', cancel);
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function decodePath(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    throw new HttpError(400, 'Invalid URL encoding');
  }
}

function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Math.min(Number(match[2]), size);
    return suffix > 0 ? { start: size - suffix, end: size - 1 } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

async function serveFile(req, res, file, size, type, media = false) {
  const headers = { 'Content-Type': type, 'Content-Length': size };
  if (type === 'application/json') headers['Content-Disposition'] = 'attachment';
  let status = 200;
  let range;
  if (media) {
    headers['Accept-Ranges'] = 'bytes';
    headers['Content-Security-Policy'] = 'sandbox';
    if (req.headers.range !== undefined) {
      range = rangeOf(req.headers.range, size);
      if (!range) {
        res.writeHead(416, { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      status = 206;
      headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
      headers['Content-Length'] = range.end - range.start + 1;
    }
  }

  let handle;
  try {
    handle = await open(file);
  } catch (error) {
    if (media && ['ENOENT', 'ENOTDIR'].includes(error.code)) {
      throw new HttpError(404, 'Asset file is missing. Re-import the original file to restore it.');
    }
    if (media && storageDenied(error)) throw new HttpError(403, 'CineScore cannot read the asset. Check local file permissions.');
    throw error;
  }
  try {
    if (media) {
      const disk = await handle.stat();
      if (!disk.isFile() || disk.size !== size) {
        throw new HttpError(422, 'Asset file is damaged. Re-import the original file to restore it.');
      }
    }
    res.writeHead(status, headers);
    if (req.method === 'HEAD') res.end();
    else await pipeline(handle.createReadStream({ ...range, autoClose: false }), res);
  } finally {
    await handle.close();
  }
}

async function serveStatic(req, res, path) {
  const segments = path.slice(1).split('/');
  if (/[\\\x00-\x1f\x7f]/.test(path) || segments.some(segment => segment.startsWith('.'))) {
    throw new HttpError(404, 'Not found');
  }
  let file, info;
  try {
    const base = await realpath(publicDir);
    file = await realpath(resolve(base, path === '/' ? 'index.html' : segments.join('/')));
    if (!file.startsWith(base + sep)) throw new HttpError(404, 'Not found');
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new HttpError(404, 'Not found');
    throw error;
  }
  const type = staticTypes[extname(file).toLowerCase()];
  if (!info.isFile() || !type) throw new HttpError(404, 'Not found');
  await serveFile(req, res, file, info.size, type);
}

const subscribers = new Set();
function sendEvent(res, event) {
  if (!res.write(event)) res.destroy();
}

function formatProjectEvent(state) {
  return `id: ${state.revision}\nevent: project\ndata: ${JSON.stringify(state)}\n\n`;
}

const heartbeat = setInterval(() => {
  for (const res of subscribers) sendEvent(res, ': heartbeat\n\n');
}, 15000);
heartbeat.unref();

function requireToken(req, res) {
  const provided = Buffer.from(req.headers.authorization ?? '');
  if (provided.length !== authorization.length || !timingSafeEqual(provided, authorization)) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    throw new HttpError(401, 'Bearer token required');
  }
}

function methodNotAllowed(res, allow) {
  res.setHeader('Allow', allow);
  throw new HttpError(405, 'Method not allowed');
}

async function route(req, res) {
  const rawPath = req.url.split('?', 1)[0];
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) throw new HttpError(400, 'Invalid request target');
  const path = decodePath(rawPath);
  const method = req.method;

  if (path === '/api/session') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return json(res, 200, { token });
  }
  if (path === '/api/project') {
    if (method === 'GET') return json(res, 200, transaction(snapshot, 'DEFERRED'));
    if (method !== 'PUT') return methodNotAllowed(res, 'GET, PUT');
    requireToken(req, res);
    const update = await readProjectUpdate(req);
    check(record(update) && Number.isSafeInteger(update.revision) && update.revision >= 0, 'revision');
    const state = transaction(() => {
      if (getProject.get().revision !== update.revision) return null;
      check(name(update.label), 'label');
      check(update.actor === undefined || name(update.actor), 'actor');
      validateProject(update.project);
      const revision = update.revision + 1;
      const serialized = JSON.stringify(update.project);
      const actor = update.actor ?? 'studio';
      const time = new Date().toISOString();
      updateProject.run(revision, serialized);
      addActivity.run(revision, update.label, actor, time);
      addRevision.run(revision, serialized, update.label, actor, time);
      return snapshot();
    });
    if (!state) return json(res, 409, { ...transaction(snapshot, 'DEFERRED'), error: 'Revision conflict' });
    const event = formatProjectEvent(state);
    for (const subscriber of subscribers) sendEvent(subscriber, event);
    return json(res, 200, state);
  }
  if (path === '/api/shelf') {
    if (method === 'GET') return json(res, 200, db.prepare('SELECT name, revision FROM project_shelf ORDER BY name COLLATE NOCASE').all());
    if (method !== 'PUT') return methodNotAllowed(res, 'GET, PUT');
    requireToken(req, res);
    const entry = await readProjectUpdate(req);
    check(record(entry) && name(entry.name) && Number.isSafeInteger(entry.revision) && entry.revision >= 0, 'shelf entry');
    const label = entry.name.trim();
    const pinned = transaction(() => {
      if (!getRevision.get(entry.revision)) throw new HttpError(404, 'Project revision not found');
      db.prepare('INSERT INTO project_shelf VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET name = excluded.name, revision = excluded.revision').run(label, entry.revision);
      return { name: label, revision: entry.revision };
    });
    return json(res, 200, pinned);
  }
  if (path === '/api/history') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return json(res, 200, getHistory.all());
  }
  if (path.startsWith('/api/history/')) {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const id = path.slice('/api/history/'.length);
    const revision = Number(id);
    check(/^(?:0|[1-9]\d*)$/.test(id) && Number.isSafeInteger(revision), 'historical revision');
    const entry = getRevision.get(revision);
    if (!entry) throw new HttpError(404, 'Project revision not found');
    const { json: serialized, ...details } = entry;
    return json(res, 200, { ...details, project: JSON.parse(serialized) });
  }
  if (path === '/api/delivery') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    return deliver(req, res);
  }
  if (path === '/api/events') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const event = formatProjectEvent(transaction(snapshot, 'DEFERRED'));
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.once('close', () => subscribers.delete(res));
    subscribers.add(res);
    sendEvent(res, event);
    return;
  }
  if (path === '/api/assets') {
    if (method === 'GET') return json(res, 200, getAssets.all());
    if (method !== 'POST') return methodNotAllowed(res, 'GET, POST');
    requireToken(req, res);
    return json(res, 201, await importAsset(req));
  }
  if (path === '/api/assets/restore') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    check(req.headers['x-restore-asset'] !== undefined, 'X-Restore-Asset');
    return json(res, 200, await importAsset(req));
  }
  if (path.startsWith('/api/assets/')) {
    const id = path.slice('/api/assets/'.length);
    const asset = assetId.test(id) && getAsset.get(id);
    if (!asset) throw new HttpError(404, 'Asset not found');
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
    return serveFile(req, res, resolve(assetDir, id), asset.size, asset.type, true);
  }
  if (path === '/api' || path.startsWith('/api/')) throw new HttpError(404, 'Not found');
  if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
  await serveStatic(req, res, path);
}

function checkRequest(req) {
  const host = req.headers.host?.toLowerCase();
  const port = req.socket.localPort;
  const allowed = ['127.0.0.1', 'localhost'].flatMap(value => port === 80 ? [value, `${value}:80`] : [`${value}:${port}`]);
  if (!allowed.includes(host)) throw new HttpError(403, 'Host is not allowed');
  const origin = new URL(`http://${host}`).origin;
  const site = req.headers['sec-fetch-site'];
  if ((req.headers.origin !== undefined && req.headers.origin !== origin)
    || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
    throw new HttpError(403, 'Origin is not allowed');
  }
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'same-origin');
  try {
    checkRequest(req);
    await route(req, res);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (!req.complete) res.setHeader('Connection', 'close');
    if (error instanceof HttpError) json(res, error.status, { error: error.message });
    else {
      console.error(error);
      json(res, 500, { error: 'Internal server error' });
    }
  }
});

const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT');
server.listen(port, '127.0.0.1', () => {
  console.log(`CineScore API listening on http://127.0.0.1:${server.address().port}`);
});
