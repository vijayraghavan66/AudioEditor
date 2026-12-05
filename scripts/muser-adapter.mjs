import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';
import { parseMidiTracks } from '../public/formats.js';

const MAX_PROJECT_BYTES = 8 * 1024 * 1024;
const MAX_CLI_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_MIDI_BYTES = 16 * 1024 * 1024;
const MAX_AUDIO_BYTES = 128 * 1024 * 1024;
const MAX_TRACKS = 64;
const MAX_CLIPS = 1024;
const MAX_NOTES = 50_000;
const MAX_AUTOMATION = 1024;
const MUSER_OPERATIONS = ['validate', 'midi', 'render', 'analyze', 'export-data', 'export-daw'];

function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function within(root, path) { const rel = relative(root, path); return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)); }
function jsonBytes(value) { return Buffer.byteLength(JSON.stringify(value)); }

/** Validate the bounded, editable subset of a Muser project before invoking its CLI. */
export function validateMuserProject(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) throw new TypeError('Muser project must be a JSON object');
  if (jsonBytes(project) > MAX_PROJECT_BYTES) throw new RangeError(`Muser project exceeds ${MAX_PROJECT_BYTES} bytes`);
  if (!finite(project.tempo) || project.tempo <= 0 || project.tempo > 400) throw new TypeError('Muser project tempo must be between 0 and 400 BPM');
  if (!Array.isArray(project.tracks) || project.tracks.length < 1 || project.tracks.length > MAX_TRACKS) throw new TypeError(`Muser project must have 1–${MAX_TRACKS} tracks`);
  if (project.sections !== undefined && (!Array.isArray(project.sections) || project.sections.length > 256)) throw new TypeError('Muser sections must be a bounded array');
  if (project.form !== undefined && (!Array.isArray(project.form) || project.form.length > 512)) throw new TypeError('Muser form must be a bounded array');
  let clips = 0, notes = 0, automation = 0;
  for (const [trackIndex, track] of project.tracks.entries()) {
    if (!track || typeof track !== 'object' || Array.isArray(track) || typeof track.instrument !== 'string' || !track.instrument.trim() || track.instrument.length > 256) {
      throw new TypeError(`Muser track ${trackIndex + 1} needs an instrument name`);
    }
    if (track.clips !== undefined && (!Array.isArray(track.clips) || (clips += track.clips.length) > MAX_CLIPS)) throw new RangeError(`Muser project exceeds ${MAX_CLIPS} clips`);
    for (const [clipIndex, clip] of (track.clips ?? []).entries()) {
      if (!clip || typeof clip !== 'object' || Array.isArray(clip) || !finite(clip.start) || clip.start < 0 || !finite(clip.length) || clip.length <= 0 || clip.length > 100_000) {
        throw new TypeError(`Muser track ${trackIndex + 1} clip ${clipIndex + 1} has invalid beat timing`);
      }
      if (clip.notes !== undefined && !Array.isArray(clip.notes)) throw new TypeError(`Muser track ${trackIndex + 1} clip ${clipIndex + 1} notes must be an array`);
      for (const [noteIndex, note] of (clip.notes ?? []).entries()) {
        if (++notes > MAX_NOTES) throw new RangeError(`Muser project exceeds ${MAX_NOTES} explicit notes`);
        if (!note || typeof note !== 'object' || !Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127
          || !finite(note.start) || note.start < 0 || !finite(note.length) || note.length <= 0 || note.start > clip.length + 0.000001
          || !finite(note.velocity ?? 0.8) || (note.velocity ?? 0.8) < 0 || (note.velocity ?? 0.8) > 1) {
          throw new TypeError(`Muser track ${trackIndex + 1} clip ${clipIndex + 1} note ${noteIndex + 1} is invalid`);
        }
      }
    }
    if (track.automation !== undefined && (!Array.isArray(track.automation) || (automation += track.automation.length) > MAX_AUTOMATION)) throw new RangeError(`Muser project exceeds ${MAX_AUTOMATION} automation lanes`);
  }
  if (project.automation !== undefined && (!Array.isArray(project.automation) || (automation += project.automation.length) > MAX_AUTOMATION)) throw new RangeError(`Muser project exceeds ${MAX_AUTOMATION} automation lanes`);
  return { trackCount: project.tracks.length, clipCount: clips, explicitNoteCount: notes, automationLaneCount: automation };
}

function safeCatalog(value) {
  const scrub = (item, depth = 0) => {
    if (depth > 8) return undefined;
    if (Array.isArray(item)) return item.slice(0, 2000).map(child => scrub(child, depth + 1)).filter(child => child !== undefined);
    if (!item || typeof item !== 'object') {
      if (typeof item !== 'string') return item;
      if (/^(?:[A-Za-z]:\\|\/)/.test(item) || /(?:^|\s)(?:\/Users\/|\/home\/|[A-Za-z]:\\Users\\)/i.test(item)) return '<local-path>';
      return item.slice(0, 500);
    }
    const result = {};
    for (const [key, child] of Object.entries(item).slice(0, 128)) {
      if (/path|directory|filename|filepath|sourcefile|rootdir/i.test(key)) continue;
      const safe = scrub(child, depth + 1);
      if (safe !== undefined) result[key] = safe;
    }
    return result;
  };
  return scrub(value);
}

function scrubText(text, root) {
  return text.replaceAll(root, '<project-root>')
    .replace(/(?:[A-Za-z]:\\|\/)(?:[^\s"']+[\\/]){2,}[^\s"']*/g, '<local-path>')
    .slice(0, MAX_CLI_OUTPUT_BYTES);
}

function safeEnv(envNames) {
  const allowed = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'VIRTUAL_ENV', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'MUSER_SFZ_PATH', 'MUSER_SERUM_PATH', ...(envNames ?? [])]);
  return Object.fromEntries([...allowed].filter(key => typeof process.env[key] === 'string').map(key => [key, process.env[key]]));
}

function run(executable, prefixArgs, args, { cwd, env, signal, timeoutMs, maxBytes = MAX_CLI_OUTPUT_BYTES, projectRoot } = {}) {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const child = spawn(executable, [...prefixArgs, ...args], { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = [];
    let outBytes = 0, errBytes = 0, settled = false, killTimer, timeout;
    const cleanup = () => { signal?.removeEventListener('abort', abort); clearTimeout(timeout); };
    const finish = (error, value) => { if (settled) return; settled = true; cleanup(); if (error) reject(error); else resolveResult(value); };
    const stop = reason => {
      child.kill('SIGTERM');
      killTimer ??= setTimeout(() => child.kill('SIGKILL'), 500);
      killTimer.unref?.();
      finish(reason);
    };
    const abort = () => stop(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => stop(new Error('Muser command timed out')), timeoutMs);
    timeout.unref?.();
    child.once('error', error => finish(new Error(`Muser CLI could not start (${error.code ?? error.name}). Configure MUSER_CLI_PATH to a local muser executable.`)));
    child.stdout.on('data', chunk => {
      outBytes += chunk.length;
      if (outBytes > maxBytes) stop(new RangeError(`Muser CLI output exceeded ${maxBytes} bytes`)); else out.push(chunk);
    });
    child.stderr.on('data', chunk => { errBytes += chunk.length; if (errBytes <= 64 * 1024) err.push(chunk); });
    child.once('close', (code, childSignal) => {
      if (killTimer) clearTimeout(killTimer);
      if (settled) return;
      const stdout = Buffer.concat(out).toString('utf8');
      const stderr = scrubText(Buffer.concat(err).toString('utf8').trim(), projectRoot ?? cwd);
      if (code !== 0) return finish(new Error(`Muser command failed (${code ?? childSignal})${stderr ? `: ${stderr.slice(-2000)}` : ''}`));
      finish(null, stdout);
    });
  });
}

function parseJsonOutput(label, output) {
  try { return JSON.parse(output); }
  catch { throw new TypeError(`Muser ${label} did not return valid JSON with --json`); }
}

function midiPlan(project, midiBuffer) {
  const parts = parseMidiTracks(midiBuffer.buffer.slice(midiBuffer.byteOffset, midiBuffer.byteOffset + midiBuffer.byteLength));
  if (!parts.length) throw new TypeError('Muser MIDI export contains no editable note tracks');
  if (parts.length > MAX_TRACKS) throw new RangeError(`Muser MIDI export contains more than ${MAX_TRACKS} tracks`);
  const duration = Math.max(...parts.flatMap(part => part.notes.map(note => note.start + note.duration)));
  const totalNotes = parts.reduce((sum, part) => sum + part.notes.length, 0);
  if (totalNotes > MAX_NOTES) throw new RangeError(`Muser MIDI export exceeds ${MAX_NOTES} editable notes`);
  const partTracks = parts.map((part, index) => ({
    id: `muser-${part.trackIndex}-${part.channel}-${part.program}`,
    name: part.trackName.slice(0, 120), kind: 'midi', instrument: 'triangle',
    role: part.channel === 9 ? 'percussion' : (/bass/i.test(part.trackName) || part.family === 'Bass' ? 'bass' : 'muser'),
    midiProgram: part.program, midiChannel: part.channel, instrumentFamily: part.family,
    notes: part.notes.slice(0, MAX_NOTES).map((note, noteIndex) => ({ id: `muser-note-${index}-${noteIndex}`, ...note })),
  }));
  const automation = [];
  for (const [index, track] of project.tracks.entries()) for (const lane of track.automation ?? []) automation.push({ trackIndex:index, trackName:String(track.name ?? `Track ${index + 1}`).slice(0, 120), ...lane });
  for (const lane of project.automation ?? []) automation.push({ trackIndex:null, trackName:'Master', ...lane });
  return {
    schemaVersion:1, sourceEngine:'muser', sourceProjectId:createHash('sha256').update(JSON.stringify(project)).digest('hex'),
    brief:{ title:String(safeCatalog(project.name ?? 'Muser composition')).slice(0, 120), duration:Math.max(0.1, duration), bpm:project.tempo, key:'C', scale:'major' },
    tempo:project.tempo, timeSignature:project.time_signature ?? { numerator:4, denominator:4 },
    tracks:partTracks,
    arrangement:{ sections:Array.isArray(project.sections) ? safeCatalog(project.sections) : [], form:Array.isArray(project.form) ? safeCatalog(project.form) : [] },
    automation:safeCatalog(automation),
    midi:midiBuffer,
  };
}

/**
 * Connect CineScore to an already installed local Muser executable. Muser is a
 * deterministic structured-project renderer; it does not invent a score from
 * a prompt. The adapter exposes discovery, validation, editable MIDI import,
 * audio rendering, analysis, and DAW export without bundling Muser or libraries.
 */
export function createMuserAdapter({ command = process.env.MUSER_CLI_PATH || 'muser', args = [], cwd = process.env.MUSER_PROJECT_ROOT || process.cwd(), envNames = [], timeoutMs = 120_000 } = {}) {
  if (typeof command !== 'string' || !command.trim() || command.length > 2048 || command.includes('\0')) throw new TypeError('Muser CLI command must be a configured executable name or path');
  if (!Array.isArray(args) || args.length > 32 || args.some(arg => typeof arg !== 'string' || arg.length > 2048 || arg.includes('\0'))) throw new TypeError('Muser CLI arguments must be a bounded string array');
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) throw new RangeError('Muser CLI timeout must be between 1 ms and 10 minutes');
  const workingDirectory = resolve(cwd);
  const env = safeEnv(envNames);
  const invoke = (parts, options = {}) => run(command, args, parts, { cwd:workingDirectory, env, timeoutMs, projectRoot:workingDirectory, ...options });

  async function resolveProject(projectPath) {
    if (typeof projectPath !== 'string' || !projectPath.trim() || projectPath.length > 4096 || projectPath.includes('\0')) throw new TypeError('Choose a Muser project JSON file');
    const rootPath = await realpath(workingDirectory);
    const resolved = await realpath(isAbsolute(projectPath) ? projectPath : resolve(rootPath, projectPath));
    if (!within(rootPath, resolved)) throw new TypeError('Muser project must be inside the configured MUSER_PROJECT_ROOT');
    const info = await stat(resolved);
    if (!info.isFile() || info.size > MAX_PROJECT_BYTES) throw new RangeError(`Muser project must be a file up to ${MAX_PROJECT_BYTES} bytes`);
    const bytes = await readFile(resolved);
    let project;
    try { project = JSON.parse(bytes.toString('utf8')); }
    catch { throw new TypeError('Muser project file must contain valid JSON'); }
    validateMuserProject(project);
    return { rootPath, resolved, project };
  }

  async function withTemp(callback) {
    const dir = await mkdtemp(resolve(tmpdir(), 'cinescore-muser-'));
    try { return await callback(dir); }
    finally { await rm(dir, { recursive:true, force:true }); }
  }

  return {
    id:'muser', name:'Muser', configured:true,
    capabilities:['discover', 'validate-project', 'editable-midi', 'sections', 'automation', 'render-audio', 'analyze', 'export-daw'],
    async discover({ signal } = {}) {
      const entries = await Promise.all([
        ['instruments', ['instruments', '--json']],
        ['sounds', ['sounds', 'list', '--json']],
        ['effects', ['effects', '--json']],
      ].map(async ([key, parts]) => [key, safeCatalog(parseJsonOutput(key, await invoke(parts, { signal })))]));
      return { engine:'Muser', supportedOperations:[...MUSER_OPERATIONS], catalogs:Object.fromEntries(entries) };
    },
    async validate(projectPath, { signal } = {}) {
      const { resolved, project } = await resolveProject(projectPath);
      const structure = validateMuserProject(project);
      const output = await invoke(['validate', resolved], { signal });
      return { valid:true, projectName:String(safeCatalog(project.name ?? basename(resolved, '.json'))).slice(0, 120), structure, message:scrubText(output.trim(), workingDirectory).slice(0, 2000) };
    },
    async importProject(projectPath, { signal } = {}) {
      const { resolved, project } = await resolveProject(projectPath);
      const structure = validateMuserProject(project);
      await invoke(['validate', resolved], { signal });
      return withTemp(async dir => {
        const midiPath = resolve(dir, 'composition.mid');
        const dataPath = resolve(dir, 'composition-data.json');
        await invoke(['midi', resolved, '-o', midiPath], { signal });
        await invoke(['export-data', resolved, '-o', dataPath, '--fps', '30'], { signal });
        const [midiInfo, dataInfo] = await Promise.all([stat(midiPath), stat(dataPath)]);
        if (midiInfo.size > MAX_MIDI_BYTES) throw new RangeError(`Muser MIDI export exceeds ${MAX_MIDI_BYTES} bytes`);
        if (dataInfo.size > MAX_CLI_OUTPUT_BYTES) throw new RangeError('Muser visualization data exceeds the import limit');
        const [midi, dataBytes] = await Promise.all([readFile(midiPath), readFile(dataPath)]);
        let visualData;
        try { visualData = JSON.parse(dataBytes.toString('utf8')); }
        catch { throw new TypeError('Muser export-data did not write valid JSON'); }
        const plan = midiPlan(project, midi);
        return { ...plan, structure, visualData:safeCatalog(visualData) };
      });
    },
    async render(projectPath, { signal, sampleRate = 48_000 } = {}) {
      if (!Number.isInteger(sampleRate) || sampleRate < 8_000 || sampleRate > 192_000) throw new RangeError('Muser preview sample rate must be 8000–192000 Hz');
      const { resolved, project } = await resolveProject(projectPath);
      await invoke(['validate', resolved], { signal });
      return withTemp(async dir => {
        const output = resolve(dir, 'preview.wav');
        await invoke(['render', resolved, '-o', output, '--sample-rate', String(sampleRate)], { signal });
        const info = await stat(output);
        if (!info.isFile() || info.size > MAX_AUDIO_BYTES) throw new RangeError(`Muser render exceeds ${MAX_AUDIO_BYTES} bytes`);
        return { audio:await readFile(output), mimeType:'audio/wav', durationBeats:estimateProjectBeats(project), sampleRate };
      });
    },
    async analyze(projectPath, { signal, audio = true } = {}) {
      const { resolved } = await resolveProject(projectPath);
      const output = await invoke(['analyze', resolved, ...(audio ? ['--audio'] : [])], { signal, maxBytes:64 * 1024 });
      return { report:scrubText(output.trim(), workingDirectory) };
    },
    async exportDaw(projectPath, outputDirectory, { signal } = {}) {
      const { rootPath, resolved } = await resolveProject(projectPath);
      if (typeof outputDirectory !== 'string' || !outputDirectory.trim() || outputDirectory.length > 4096 || outputDirectory.includes('\0')) throw new TypeError('Choose a DAW export directory');
      const target = resolve(rootPath, outputDirectory);
      if (!within(rootPath, target) || target === rootPath) throw new TypeError('DAW export directory must be inside MUSER_PROJECT_ROOT');
      let existing = dirname(target), actualParent;
      while (true) {
        try { actualParent = await realpath(existing); break; }
        catch (error) { if (error.code !== 'ENOENT') throw error; const next = dirname(existing); if (next === existing) throw error; existing = next; }
      }
      if (!within(rootPath, actualParent)) throw new TypeError('DAW export directory resolves outside MUSER_PROJECT_ROOT');
      await mkdir(target, { recursive:true });
      const actualTarget = await realpath(target);
      if (!within(rootPath, actualTarget)) throw new TypeError('DAW export directory resolves outside MUSER_PROJECT_ROOT');
      await invoke(['validate', resolved], { signal });
      await invoke(['export-daw', resolved, '-o', target], { signal });
      const files = (await readdir(target, { withFileTypes:true })).filter(entry => entry.isFile()).slice(0, 128).map(entry => entry.name);
      return { files, fileCount:files.length };
    },
  };
}

function estimateProjectBeats(project) {
  return Math.max(0, ...project.tracks.flatMap(track => (track.clips ?? []).map(clip => clip.start + clip.length)));
}

export const MUSER_CAPABILITY_OPERATIONS = Object.freeze([...MUSER_OPERATIONS]);
