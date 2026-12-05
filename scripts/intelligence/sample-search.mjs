import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { extname, relative, resolve, sep } from 'node:path';
import { extractAudioFeaturesFromFile } from './audio-features.mjs';

const AUDIO_EXTENSIONS = new Set(['.wav', '.aif', '.aiff', '.flac', '.mp3', '.ogg', '.opus', '.m4a', '.aac']);
const WORDS = value => String(value ?? '').normalize('NFKD').toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const within = (root, file) => file === root || file.startsWith(root + sep);

function stableId(relPath) {
  return createHash('sha256').update(relPath.split(sep).join('/')).digest('hex');
}

async function fileSha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Scan an explicitly configured library root. Symlinks are skipped; returned paths are
 * relative to the configured root so local absolute paths never enter catalog records.
 * Feature extraction is WAV-only in this dependency-free implementation; other formats
 * remain searchable by filename and supplied metadata until a codec adapter is provided.
 */
export async function* iterateSampleFiles({ root, metadataFor = () => ({}), featureExtractor = extractAudioFeaturesFromFile, includeFeatures = true, extensions = AUDIO_EXTENSIONS, signal, shouldIndex } = {}) {
  if (typeof root !== 'string' || !root.trim()) throw new TypeError('A configured sample root is required');
  const configuredRoot = resolve(root);
  let realRoot;
  try { realRoot = await realpath(configuredRoot); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  if ((await lstat(configuredRoot)).isSymbolicLink()) throw new TypeError('Sample root must not be a symbolic link');
  // Nested async generators avoid accumulating the whole library when a caller wants to persist each row.
  async function* walkEntries(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    for (const entry of entries) {
      if (signal?.aborted) throw signal.reason ?? new Error('Sample indexing cancelled');
      if (entry.name.startsWith('.') || /^(node_modules|downloads?)$/i.test(entry.name)) continue;
      const absolute = resolve(directory, entry.name), info = await lstat(absolute);
      if (info.isSymbolicLink()) continue;
      if (info.isDirectory()) { yield* walkEntries(absolute); continue; }
      const ext = extname(entry.name).toLowerCase();
      if (!info.isFile() || !extensions.has(ext)) continue;
      const realFile = await realpath(absolute);
      if (!within(realRoot, realFile)) continue;
      const relativePath = relative(realRoot, absolute).split(sep).join('/');
      const sourceMtimeMs = info.mtimeMs;
      const metadata = await metadataFor({ path: relativePath, name: entry.name, extension: ext, size: info.size, mtimeMs: sourceMtimeMs });
      const record = { id: stableId(relativePath), path: relativePath, name: entry.name, extension: ext, sizeBytes: info.size, sourceMtimeMs, metadata: sanitizeMetadata(metadata), features: null, featureError: null };
      if (shouldIndex && !(await shouldIndex(record))) {
        yield { ...record, skipped: true };
        continue;
      }
      record.sha256 = await fileSha256(absolute);
      if (includeFeatures && ext === '.wav') {
        try { record.features = await featureExtractor(absolute); }
        catch (error) { record.featureError = error.message; }
      }
      yield record;
    }
  }
  yield* walkEntries(realRoot);
}

export async function indexSampleFiles(options = {}) {
  const records = [];
  for await (const item of iterateSampleFiles(options)) records.push(item);
  return records;
}

function sanitizeMetadata(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out = {};
  for (const key of ['instrument', 'family', 'category', 'source', 'license', 'tags', 'description', 'key', 'bpm', 'durationSeconds', 'oneShot', 'loop']) {
    const item = value[key];
    if (item === undefined || item === null) continue;
    if (key === 'tags') out.tags = [...new Set((Array.isArray(item) ? item : [item]).map(x => String(x).trim()).filter(Boolean))].slice(0, 64);
    else if (typeof item === 'string') out[key] = item.slice(0, 512);
    else if (typeof item === 'number' && Number.isFinite(item)) out[key] = item;
    else if (typeof item === 'boolean') out[key] = item;
  }
  return out;
}

function textScore(item, query) {
  const terms = WORDS(query);
  if (!terms.length) return null;
  const metadata = item.metadata ?? {};
  const weightedText = [
    [item.name, 1.0], [item.path, 0.7], [metadata.tags?.join(' '), 1.3],
    [metadata.instrument, 1.5], [metadata.family, 1.2], [metadata.category, 1.2],
    [metadata.description, 0.8], [metadata.source, 0.35],
  ];
  const tokens = new Set(weightedText.flatMap(([value]) => WORDS(value)));
  let hits = 0, score = 0;
  for (const term of new Set(terms)) {
    if (tokens.has(term)) { hits++; score += 1; continue; }
    const prefix = [...tokens].some(token => token.length >= 4 && term.length >= 4 && (token.startsWith(term) || term.startsWith(token)));
    if (prefix) { hits++; score += 0.55; }
  }
  const total = new Set(terms).size;
  if (!hits) return 0;
  const fieldBoost = weightedText.reduce((boost, [value, weight]) => {
    const fieldTerms = new Set(WORDS(value));
    return boost + (terms.some(term => fieldTerms.has(term)) ? weight : 0);
  }, 0) / Math.max(1, terms.length);
  return Math.min(1, (score / total) * Math.min(1.35, fieldBoost));
}

const FEATURE_RANGES = {
  durationSeconds: 60,
  rms: 1,
  peak: 1,
  zeroCrossingRate: 0.5,
  spectralCentroidHz: 12000,
  spectralRolloff85Hz: 18000,
  estimatedTempoBpm: 240,
};
const FEATURE_KEYS = Object.keys(FEATURE_RANGES);

function acousticSimilarity(actual, desired) {
  if (!actual || !desired || typeof desired !== 'object') return null;
  const keys = FEATURE_KEYS.filter(key => Number.isFinite(Number(actual[key])) && Number.isFinite(Number(desired[key])));
  if (!keys.length) return null;
  let weighted = 0, weightTotal = 0;
  for (const key of keys) {
    const range = FEATURE_RANGES[key];
    const scale = key === 'durationSeconds' || key.startsWith('spectral') ? Math.log1p(range) : range;
    const a = key === 'durationSeconds' || key.startsWith('spectral') ? Math.log1p(Math.max(0, Number(actual[key]))) : Number(actual[key]);
    const b = key === 'durationSeconds' || key.startsWith('spectral') ? Math.log1p(Math.max(0, Number(desired[key]))) : Number(desired[key]);
    const weight = key === 'estimatedTempoBpm' ? 1.4 : key === 'spectralCentroidHz' ? 1.2 : 1;
    const similarity = 1 - Math.min(1, Math.abs(a - b) / Math.max(1e-9, scale));
    weighted += similarity * weight; weightTotal += weight;
  }
  return weighted / weightTotal;
}

function metadataFilter(item, filters = {}) {
  const metadata = item.metadata ?? {};
  if (filters.instrument && String(metadata.instrument ?? '').toLocaleLowerCase() !== String(filters.instrument).toLocaleLowerCase()) return false;
  if (filters.family && String(metadata.family ?? '').toLocaleLowerCase() !== String(filters.family).toLocaleLowerCase()) return false;
  if (filters.category && String(metadata.category ?? '').toLocaleLowerCase() !== String(filters.category).toLocaleLowerCase()) return false;
  if (filters.license && String(metadata.license ?? '').toLocaleLowerCase() !== String(filters.license).toLocaleLowerCase()) return false;
  if (filters.oneShot !== undefined && Boolean(metadata.oneShot) !== Boolean(filters.oneShot)) return false;
  if (filters.loop !== undefined && Boolean(metadata.loop) !== Boolean(filters.loop)) return false;
  if (Number.isFinite(filters.minDuration) && (Number(item.features?.durationSeconds ?? metadata.durationSeconds) || 0) < filters.minDuration) return false;
  if (Number.isFinite(filters.maxDuration) && (Number(item.features?.durationSeconds ?? metadata.durationSeconds) || 0) > filters.maxDuration) return false;
  if (filters.tags?.length) {
    const tags = new Set((metadata.tags ?? []).map(tag => String(tag).toLocaleLowerCase()));
    if (!filters.tags.every(tag => tags.has(String(tag).toLocaleLowerCase()))) return false;
  }
  return true;
}

/** Search an in-memory indexed catalogue with deterministic semantic/acoustic ranking. */
export function searchSamples(items, { text = '', features = null, filters = {}, limit = 30, weights = {} } = {}) {
  if (!Array.isArray(items)) throw new TypeError('items must be an indexed sample array');
  const queryWeights = { semantic: 0.7, acoustic: 0.3, ...weights };
  const semanticWeight = Math.max(0, Number(queryWeights.semantic) || 0);
  const acousticWeight = Math.max(0, Number(queryWeights.acoustic) || 0);
  const boundedLimit = Math.max(0, Math.min(500, Math.floor(Number(limit) || 30)));
  return items.filter(item => metadataFilter(item, filters)).map(item => {
    const semantic = textScore(item, text);
    const acoustic = acousticSimilarity(item.features, features);
    let totalWeight = (semantic === null ? 0 : semanticWeight) + (acoustic === null ? 0 : acousticWeight);
    let score = totalWeight ? ((semantic ?? 0) * (semantic === null ? 0 : semanticWeight) + (acoustic ?? 0) * (acoustic === null ? 0 : acousticWeight)) / totalWeight : 0;
    // Exact instrument/category constraints act as useful ranking signals as well as filters.
    if (filters.instrument) score = Math.min(1, score + 0.05);
    return { ...item, score: Number(score.toFixed(8)), match: { semantic: semantic === null ? null : Number(semantic.toFixed(8)), acoustic: acoustic === null ? null : Number(acoustic.toFixed(8)) } };
  }).filter(item => !(String(text).trim() && features && !item.match.semantic && !item.match.acoustic) && !(String(text).trim() && !features && item.match.semantic === 0))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path, undefined, { numeric: true })).slice(0, boundedLimit);
}

export const sampleSearchSchema = Object.freeze({
  query: 'text: string, features?: {durationSeconds,rms,peak,zeroCrossingRate,spectralCentroidHz,spectralRolloff85Hz,estimatedTempoBpm}',
  filters: ['instrument', 'family', 'category', 'license', 'tags', 'oneShot', 'loop', 'minDuration', 'maxDuration'],
  features: FEATURE_KEYS,
});
