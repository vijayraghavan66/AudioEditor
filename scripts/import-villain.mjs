import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { basename, dirname, extname, resolve } from 'node:path';

const usage = `Usage: node scripts/import-villain.mjs MANIFEST.json
Uses the local Studio server (PORT, default 4317). The project must be empty.

Manifest fields:
  name, bpm, key, fps
  master: { file, duration, name?, start?, sha256? }
  stems: exactly 10 { file, duration, name?, start?, sha256? } entries
  midi: { file, name?, start?, sha256? }
  provenance: { file, sha256? } (a JSON object)
Paths resolve relative to the manifest. All times are in seconds.
The master and MIDI tracks start muted for reference against the stem mix.
The source files and a separate baseline snapshot are stored as original bytes
and a content-addressed JSON asset, respectively.`;

const audioTypes = {
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.aif': 'audio/aiff',
  '.aiff': 'audio/aiff', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
};
const colors = [
  '#e8ae70', '#81b6c8', '#c895bb', '#9fb885', '#d6847b',
  '#aaa6e0', '#6dc5ae', '#d4c683', '#778ed5', '#d0a492',
];

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

async function inspectSource(directory, entry, role, types) {
  requireCondition(isObject(entry) && isText(entry.file), `${role}.file is required`);
  const path = resolve(directory, entry.file);
  const filename = basename(path);
  const type = types[extname(filename).toLowerCase()];
  requireCondition(type, `${role}: unsupported file extension (${filename})`);
  const info = await stat(path);
  requireCondition(info.isFile() && info.size > 0, `${role}: expected a nonempty regular file`);
  const blob = await openAsBlob(path, { type });
  const hash = createHash('sha256');
  for await (const chunk of blob.stream()) hash.update(chunk);
  const id = hash.digest('hex');
  requireCondition(entry.sha256 === undefined || entry.sha256 === id, `${role}: SHA-256 mismatch`);
  return { blob, id, filename };
}

function placement(entry, source, role) {
  const { name = source.filename, start = 0 } = entry;
  requireCondition(isText(name), `${role}.name must be nonempty`);
  requireCondition(Number.isFinite(start) && start >= 0, `${role}.start must be nonnegative`);
  return { name, start };
}

async function inspectAudio(directory, entry, role) {
  const source = await inspectSource(directory, entry, role, audioTypes);
  const position = placement(entry, source, role);
  const { duration } = entry;
  requireCondition(Number.isFinite(duration) && duration > 0 && Number.isFinite(position.start + duration),
    `${role}.duration must be positive and give a finite end time`);
  return { ...source, ...position, duration };
}

function track(id, name, color, mute = false) {
  return { id, name, color, gain: 1, pan: 0, mute, solo: false, clips: [] };
}

function audioTrack(source, id, color, mute) {
  const { id: asset, name, start, duration } = source;
  const result = track(id, name, color, mute);
  result.kind = 'audio';
  result.clips.push({ id: `${id}-clip`, name, asset, start, offset: 0, duration, gain: 1, fadeIn: 0, fadeOut: 0 });
  return result;
}

async function importVillain(manifestPath) {
  const directory = dirname(resolve(manifestPath));
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  requireCondition(isObject(manifest), 'Expected a manifest JSON object');
  const { name, bpm, key, fps } = manifest;
  requireCondition(isText(name) && isText(key), 'Manifest name and key are required');
  requireCondition(Number.isFinite(bpm) && bpm > 0, 'Manifest bpm must be positive');
  requireCondition(Number.isFinite(fps) && fps > 0, 'Manifest fps must be positive');
  requireCondition(Array.isArray(manifest.stems) && manifest.stems.length === 10,
    'Manifest must list exactly 10 stems in timeline order');

  const master = await inspectAudio(directory, manifest.master, 'master');
  const stems = [];
  for (const [index, entry] of manifest.stems.entries()) {
    stems.push(await inspectAudio(directory, entry, `stems[${index}]`));
  }
  requireCondition(new Set(stems.map(source => source.id)).size === 10,
    'Each stem must have distinct source bytes');
  const midi = await inspectSource(directory, manifest.midi, 'midi', { '.mid': 'audio/midi', '.midi': 'audio/midi' });
  const midiPosition = placement(manifest.midi, midi, 'midi');
  const provenance = await inspectSource(directory, manifest.provenance, 'provenance', { '.json': 'application/json' });
  requireCondition(isObject(JSON.parse(await provenance.blob.text())), 'Provenance must be a JSON object');

  const { parseMidi } = await import('../public/formats.js');
  let duration = Math.max(...[master, ...stems].map(source => source.start + source.duration));
  const notes = parseMidi(await midi.blob.arrayBuffer()).map((note, index) => {
    const start = note.start + midiPosition.start;
    const end = start + note.duration;
    requireCondition(Number.isInteger(note.pitch) && note.pitch >= 0 && note.pitch <= 127 &&
      Number.isFinite(start) && start >= 0 && Number.isFinite(end) && note.duration > 0 &&
      note.velocity > 0 && note.velocity <= 1, 'MIDI contains an invalid note');
    duration = Math.max(duration, end);
    return { ...note, id: `villain-note-${index + 1}`, start };
  });
  const project = {
    name, bpm, key, fps, duration, master: 1, markers: [], loop: null, video: null,
    tracks: [
      ...stems.map((source, index) => audioTrack(source, `villain-stem-${index + 1}`, colors[index], false)),
      audioTrack(master, 'villain-master', '#a4adbc', true),
      { ...track('villain-midi', midiPosition.name, '#aaa6e0', true), kind: 'midi', instrument: 'triangle', notes },
    ],
  };

  const describe = ({ id, filename, blob }) => ({ id, name: filename, size: blob.size, type: blob.type });
  const sources = {
    master: describe(master), stems: stems.map(describe), midi: describe(midi),
    provenance: describe(provenance),
  };
  const baselineBytes = JSON.stringify({ version: 1, sources, project }, null, 2) + '\n';
  const baseline = {
    filename: 'villain-baseline.json',
    id: createHash('sha256').update(baselineBytes).digest('hex'),
    blob: new Blob([baselineBytes], { type: 'application/json' }),
  };

  const port = Number(process.env.PORT ?? 4317);
  requireCondition(Number.isInteger(port) && port > 0 && port <= 65535, 'PORT must be between 1 and 65535');
  const origin = `http://127.0.0.1:${port}`;
  async function request(path, options) {
    const response = await fetch(origin + path, { ...options, redirect: 'error' });
    if (response.status === 409 && path === '/api/project') {
      throw new Error('Project changed during import. The current project was preserved.');
    }
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status} ${await response.text()}`);
    return response.json();
  }

  const { revision, project: current } = await request('/api/project');
  requireCondition(Number.isSafeInteger(revision) && current.tracks.length === 0 && !current.video &&
    current.markers.length === 0 && !current.loop, 'Import requires an empty Studio project');
  const { token } = await request('/api/session');
  requireCondition(isText(token), 'Studio did not issue a session token');
  const authorization = `Bearer ${token}`;
  for (const source of [master, ...stems, midi, provenance, baseline]) {
    const asset = await request('/api/assets', {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': source.blob.type, 'X-Filename': encodeURIComponent(source.filename) },
      body: source.blob,
    });
    requireCondition(asset.id === source.id && asset.size === source.blob.size,
      `Studio returned a different asset for ${source.filename}`);
  }

  const state = await request('/api/project', {
    method: 'PUT',
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ revision, project, label: `Import villain score (10 stems, baseline ${baseline.id})` }),
  });
  return { revision: state.revision, baseline: describe(baseline), sources, activity: state.activity };
}

const args = process.argv.slice(2);
if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
  console.log(usage);
} else if (args.length !== 1 || args[0].startsWith('-')) {
  console.error(usage);
  process.exitCode = 1;
} else {
  try {
    console.log(JSON.stringify(await importVillain(args[0]), null, 2));
  } catch (error) {
    console.error(`Import failed: ${error.message}`);
    process.exitCode = 1;
  }
}
