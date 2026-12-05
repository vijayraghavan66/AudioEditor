import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createKnowledgeStore } from './knowledge-store.mjs';
import { extractAudioFeaturesFromFile } from './audio-features.mjs';
import { iterateSampleFiles, searchSamples as rankSamples } from './sample-search.mjs';
import { inferInstrumentMetadata, parseSfzInstrumentMetadata, rankCompatibleSamples } from './instrument-mapping.mjs';
import { createCompositionPlan, evaluateComposition, learnProductionPreferences, planToOperations, PRODUCTION_PROFILES, runEvaluationLoop } from './music-director.mjs';

const moduleRoot = fileURLToPath(new URL('../../', import.meta.url));
const within = (root, candidate) => candidate === root || candidate.startsWith(`${root}${sep}`);
const mediaTypes = { '.wav':'audio/wav', '.wave':'audio/wav', '.aif':'audio/aiff', '.aiff':'audio/aiff', '.flac':'audio/flac', '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.opus':'audio/ogg', '.m4a':'audio/mp4', '.aac':'audio/aac' };
const words = value => String(value ?? '').normalize('NFKD').toLocaleLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? [];
const stablePathId = value => createHash('sha256').update(value.split(sep).join('/')).digest('hex');
const defaultDatabasePath = root => {
  const libraryKey = createHash('sha256').update(resolve(root)).digest('hex').slice(0, 16);
  return process.env.CINESCORE_INTELLIGENCE_DB ?? resolve(moduleRoot, '.runtime', `intelligence-${libraryKey}.sqlite`);
};

function metadataForPath({ path, name }) {
  const tags = [...new Set(words(`${path} ${name}`).filter(word => !['wav','wave','audio','sample','samples','instrument','instruments','sfz'].includes(word)))].slice(0, 32);
  const inferred = inferInstrumentMetadata({ name, tags });
  return {
    tags,
    ...(inferred.family !== 'unknown' ? { family: inferred.family, instrument: inferred.family } : {}),
    ...(inferred.roles.length ? { description: `Likely roles: ${inferred.roles.join(', ')}` } : {}),
    source: 'filename-and-folder heuristic',
  };
}

function mapIndexedSample(record) {
  const rawFeatures = record.features ?? {};
  const features = { ...rawFeatures,
    tempoBpm:rawFeatures.estimatedTempoBpm ?? rawFeatures.tempoBpm,
    spectralRolloffHz:rawFeatures.spectralRolloff85Hz ?? rawFeatures.spectralRolloffHz,
  };
  const metadata = { ...(record.metadata ?? {}) };
  const inferred = inferInstrumentMetadata({ name: record.name, family: metadata.family, tags: metadata.tags });
  return {
    id: record.id, sha256: record.sha256, sourcePath: record.path, name: record.name,
    mediaType: mediaTypes[record.extension] ?? null, fileSize: record.sizeBytes,
    sourceMtimeMs: record.sourceMtimeMs,
    durationSeconds: features.durationSeconds ?? metadata.durationSeconds,
    sampleRate: features.sampleRate, channels: features.channels,
    features, metadata, tags: metadata.tags ?? [], extractor: `cinescore-wav-${features.version ?? 1}`,
    inferredInstrument: inferred,
  };
}

function publicSample(row) {
  const inferred = inferInstrumentMetadata({ name: row.name, family: row.instruments?.[0]?.family ?? row.metadata?.family, tags: row.tags });
  return {
    id: row.id, contentId: row.sha256, name: row.name, sourcePath: row.sourcePath, tags: row.tags,
    features: row.features, instruments: row.instruments, metadata: row.metadata ?? {},
    inferredInstrument: inferred, preferenceScore: row.preferenceScore ?? 0,
  };
}

function parseSfzPath(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null;
  const normalized = value.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  return normalized;
}

/** Local service coordinating metadata-only indexing, retrieval, profiles and composition plans. */
export function createIntelligenceService({
  root = process.env.SAMPLE_CATALOGUE_ROOT ?? resolve(moduleRoot, 'samples'),
  store = createKnowledgeStore({ dbPath:defaultDatabasePath(root) }),
} = {}) {
  const sampleRoot = resolve(root);
  const rootPromise = realpath(sampleRoot).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
  const rootAvailable = existsSync(sampleRoot);
  const jobs = new Map();

  function ensureProfiles() {
    for (const profile of Object.values(PRODUCTION_PROFILES)) {
      if (!store.getProfile(profile.id)) store.saveProfile({ id: profile.id, name: profile.id.replaceAll('-', ' '), description: 'Built-in CineScore production profile', settings: profile });
    }
  }
  ensureProfiles();

  function status() {
    const sampleCount = store.db.prepare('SELECT COUNT(*) AS count FROM sample_asset').get().count;
    const featureCount = store.db.prepare('SELECT COUNT(*) AS count FROM sample_feature').get().count;
    const instrumentCount = store.db.prepare('SELECT COUNT(*) AS count FROM instrument_definition').get().count;
    const tagCount = store.db.prepare('SELECT COUNT(*) AS count FROM sample_tag').get().count;
    const latest = store.db.prepare('SELECT MAX(updated_at) AS indexedAt FROM sample_asset').get().indexedAt;
    const active = [...jobs.values()].find(job => job.status === 'running');
    const runningJob = active ? { id:active.id, status:active.status, startedAt:active.startedAt, progress:active.progress } : null;
    return { schemaVersion: store.schemaVersion, rootConfigured: Boolean(root), rootAvailable, indexedSamples: sampleCount, analyzedSamples: featureCount, instruments: instrumentCount, tags: tagCount, indexedAt: latest, runningJob };
  }

  function listProfiles() { return store.listProfiles(); }
  function searchKnowledge(filters) { return store.searchKnowledge(filters); }

  async function indexSfzDefinitions({ full = false, signal, onProgress = () => {} } = {}) {
    const realRoot = await rootPromise;
    if (!realRoot) return { definitions: 0, linkedSamples: 0 };
    if ((await lstat(sampleRoot)).isSymbolicLink()) throw new TypeError('Sample root must not be a symbolic link');
    let definitions = 0, linkedSamples = 0, definitionErrors = 0;
    const knownPaths = new Map();
    for (const item of store.searchSamples({ limit: 100 })) knownPaths.set(item.sourcePath, item.id);
    // Read existing source paths from SQLite without copying any media into the index.
    for (const row of store.db.prepare('SELECT id, source_path AS sourcePath FROM sample_asset').all()) knownPaths.set(row.sourcePath, row.id);
    async function walk(directory) {
      if (signal?.aborted) throw signal.reason ?? new Error('Sample indexing cancelled');
      const entries = await readdir(directory, { withFileTypes: true });
      entries.sort((a,b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      for (const entry of entries) {
        if (signal?.aborted) throw signal.reason ?? new Error('Sample indexing cancelled');
        if (entry.name.startsWith('.') || /^(node_modules|downloads?)$/i.test(entry.name)) continue;
        const path = resolve(directory, entry.name), info = await lstat(path);
        if (info.isSymbolicLink()) continue;
        if (info.isDirectory()) { await walk(path); continue; }
        if (!info.isFile() || extname(entry.name).toLowerCase() !== '.sfz') continue;
        const realFile = await realpath(path);
        if (!within(realRoot, realFile)) continue;
        const sourcePath = relative(realRoot, realFile).split(sep).join('/'), id = stablePathId(sourcePath);
        const prior = store.db.prepare('SELECT definition_json AS definitionJson FROM instrument_definition WHERE id=?').get(id);
        if (!full && prior) {
          try {
            const saved = JSON.parse(prior.definitionJson);
            if (saved.sourcePath === sourcePath && saved.fileSize === info.size && saved.sourceMtimeMs === info.mtimeMs) {
              onProgress({ type:'definition-skipped', sourcePath });
              continue;
            }
          } catch {}
        }
        let regions;
        try {
          if (info.size > 1_048_576) throw new RangeError('SFZ metadata exceeds 1 MiB');
          regions = parseSfzInstrumentMetadata(await readFile(realFile, 'utf8'));
        } catch (error) {
          definitionErrors++;
          onProgress({ type:'definition-error', sourcePath, error:error.message });
          continue;
        }
        const inferred = inferInstrumentMetadata(basename(entry.name));
        store.db.prepare("DELETE FROM sample_instrument WHERE instrument_id=? AND source='sfz-region'").run(id);
        const instrument = store.upsertInstrument({ id, name: basename(entry.name, '.sfz'), family: inferred.family, midiProgram: null,
          lowNote: regions.length ? Math.min(...regions.map(region => region.pitchRange?.[0] ?? 0)) : null,
          highNote: regions.length ? Math.max(...regions.map(region => region.pitchRange?.[1] ?? 127)) : null,
          articulation: inferred.articulations[0] ?? null,
          definition: { sourcePath, fileSize:info.size, sourceMtimeMs:info.mtimeMs, regionCount: regions.length, regions, metadataOnly: true },
        });
        definitions++;
        const sfzDirectory = dirname(sourcePath);
        for (const region of regions) {
          const localSamplePath = parseSfzPath(region.sample);
          if (!localSamplePath) continue;
          const combined = resolve(sampleRoot, sfzDirectory, ...localSamplePath.split('/'));
          if (!within(realRoot, combined)) continue;
          let resolvedSample;
          try { resolvedSample = await realpath(combined); } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
          if (!within(realRoot, resolvedSample)) continue;
          const samplePath = relative(realRoot, resolvedSample).split(sep).join('/'), sampleId = knownPaths.get(samplePath) ?? stablePathId(samplePath);
          if (!knownPaths.has(samplePath)) continue;
          store.linkInstrument({ sampleId, instrumentId: instrument.id, compatibility: 1, source: 'sfz-region' });
          linkedSamples++;
        }
        onProgress({ type:'definition-indexed', sourcePath, definitions, linkedSamples });
      }
    }
    await walk(realRoot);
    return { definitions, linkedSamples, definitionErrors };
  }

  async function index({ full = false, includeFeatures = true, signal, onProgress = () => {} } = {}) {
    let indexed = 0, skipped = 0, featureErrors = 0, instrumentLinks = 0;
    for await (const record of iterateSampleFiles({
      root: sampleRoot, metadataFor: metadataForPath, includeFeatures, signal,
      shouldIndex: full ? undefined : record => !store.sourceIsCurrent({ id: record.id, sourcePath: record.path, fileSize: record.sizeBytes, sourceMtimeMs: record.sourceMtimeMs }),
    })) {
      if (record.skipped) { skipped++; continue; }
      const sample = mapIndexedSample(record);
      store.upsertSample(sample);
      const inferred = sample.inferredInstrument;
      if (inferred.family !== 'unknown') {
        const instrumentId = `family:${inferred.family.toLocaleLowerCase().replaceAll(/[^a-z0-9]+/g, '-')}`;
        const definition = store.upsertInstrument({ id: instrumentId, name: inferred.family, family: inferred.family,
          lowNote: inferred.pitchRange?.[0] ?? null, highNote: inferred.pitchRange?.[1] ?? null,
          definition: { roles: inferred.roles, articulations: inferred.articulations, inferred: true } });
        store.linkInstrument({ sampleId: sample.id, instrumentId: definition.id, compatibility: 0.55, source: 'filename-heuristic' });
        instrumentLinks++;
      }
      // A changed source may have a new path ID only if the relative path changed. Old entries
      // are intentionally retained until an explicit prune operation can verify references.
      store.db.prepare(`INSERT INTO sample_index_state(source_path, sample_id, file_size, source_mtime_ms, sha256, indexed_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(source_path) DO UPDATE SET sample_id=excluded.sample_id,
        file_size=excluded.file_size, source_mtime_ms=excluded.source_mtime_ms, sha256=excluded.sha256, indexed_at=excluded.indexed_at`)
        .run(record.path, record.id, record.sizeBytes, record.sourceMtimeMs, record.sha256, new Date().toISOString());
      indexed++;
      if (record.featureError) featureErrors++;
      if (indexed % 25 === 0) {
        onProgress({ type:'sample-progress', indexed, skipped, featureErrors, path:record.path });
        await new Promise(resolve => setImmediate(resolve));
      }
    }
    const sfz = await indexSfzDefinitions({ full, signal, onProgress });
    return { indexed, skipped, featureErrors, instrumentLinks, ...sfz, status: status() };
  }

  function startIndex(options = {}) {
    const active = [...jobs.values()].find(job => job.status === 'running');
    if (active) return { ...active, alreadyRunning: true };
    const controller = new AbortController();
    const job = { id: randomUUID(), status: 'running', startedAt: new Date().toISOString(), progress: { indexed:0, skipped:0, featureErrors:0 }, controller };
    jobs.set(job.id, job);
    job.promise = index({ ...options, onProgress: event => {
      if (event.type === 'sample-progress') job.progress = { indexed:event.indexed, skipped:event.skipped, featureErrors:event.featureErrors };
    }, signal:controller.signal }).then(result => { Object.assign(job, { status:'completed', completedAt:new Date().toISOString(), result }); })
      .catch(error => { Object.assign(job, { status:controller.signal.aborted || error?.name === 'AbortError' ? 'cancelled' : 'failed', completedAt:new Date().toISOString(), error:error.message }); });
    return { id:job.id, status:job.status, startedAt:job.startedAt, progress:job.progress };
  }

  function jobStatus(id) {
    const job = jobs.get(id);
    if (!job) return null;
    const { promise, controller, ...view } = job;
    return view;
  }

  function cancelIndex(id) {
    const job = jobs.get(id);
    if (!job) return null;
    if (job.status === 'running') job.controller.abort(new DOMException('Index cancelled by the user','AbortError'));
    return jobStatus(id);
  }

  function findCandidates({ text = '', features = null, filters = {}, profileId = null, context = 'general', limit = 20, offset = 0 } = {}) {
    const constraints = { ...filters, profileId: profileId ?? undefined, context, limit:100 };
    const candidateRows = new Map();
    const addRows = rows => rows.forEach(row => candidateRows.set(row.id, row));
    addRows(store.searchSamples(constraints));
    for (const term of [...new Set(words(text))].slice(0, 8)) addRows(store.searchSamples({ ...constraints, query:term }));
    if (filters.instrument) addRows(store.searchSamples({ ...constraints, instrument:filters.instrument }));
    const referenceId = filters.referenceSampleId;
    const reference = referenceId ? store.getSample(referenceId) : null;
    if (reference) candidateRows.set(reference.id, reference);
    const queryFeatures = features ?? reference?.features ?? null;
    const mapped = [...candidateRows.values()].map(row => {
      const instrument = row.instruments?.[0];
      const metadata = { ...row.metadata, tags: row.tags, family: instrument?.family ?? row.metadata?.family, instrument: instrument?.name ?? row.metadata?.instrument };
      return { ...publicSample(row), metadata, path: row.sourcePath, features: row.features };
    });
    const start = Math.max(0,Math.min(500,Number(offset)||0));
    const pageSize = Math.max(1,Math.min(100,Number(limit)||20));
    const semantic = rankSamples(mapped, { text, features:queryFeatures, filters, limit:Math.min(500,Math.max(start+pageSize, 100)) });
    const target = { instrument:filters.instrument, role:filters.role, pitchRange:filters.pitchRange,
      key:filters.keyName, scale:filters.mode, genre:filters.genre, scene:filters.scene };
    const compat = new Map(rankCompatibleSamples({ target, candidates:semantic.map(item => ({ ...item, family:item.inferredInstrument?.family, roles:item.inferredInstrument?.roles, pitchRange:item.inferredInstrument?.pitchRange })), limit:semantic.length })
      .map(item => [item.candidate.id, item]));
    return semantic.map(item => {
      const compatibility = compat.get(item.id);
      const preference = Number(item.preferenceScore) || 0;
      const compatibilityScore = compatibility?.score ?? 0.35;
      const score = Math.max(0, Math.min(1, item.score * 0.72 + compatibilityScore * 0.22 + ((preference + 1) / 2) * 0.06));
      return { ...item, score:Number(score.toFixed(8)), semanticScore:item.score, compatibility:compatibility ? { score:compatibility.score, confidence:compatibility.confidence, reasons:compatibility.reasons, components:compatibility.components } : null,
        preferenceScore:preference };
    }).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(start, start+pageSize);
  }

  async function plan(brief, { profileId = 'cinematic-reveal', seed = 1, preferences = {}, filters = {}, sampleLimit = 8 } = {}) {
    const saved = store.getProfile(profileId);
    const builtin = PRODUCTION_PROFILES[profileId];
    if (!saved && !builtin) throw new TypeError(`Unknown production profile: ${profileId}`);
    const profile = saved?.settings?.tempo ? saved.settings : builtin;
    const learned = learnProductionPreferences({ density:profile.density, velocityScale:1 }, preferences);
    return createCompositionPlan(brief, {
      profileId, profile, preferences:learned, seed, sampleLimit,
      sampleSearch: async ({ query, tags, bpm, key, scale, duration, limit }) => findCandidates({
        text:query, filters:{ ...filters, tags:undefined, tempoMin:undefined, tempoMax:undefined, durationMin:0, durationMax:duration },
        profileId, context:'composition', limit,
      }).map(item => ({ ...item, score:item.score, role:item.inferredInstrument?.roles?.[0] ?? item.inferredInstrument?.family ?? 'texture', tags:[...new Set([...(item.tags ?? []), ...tags])] })),
    });
  }

  function feedback(input) {
    const { profileId='cinematic-reveal', sampleId, context='general', action='rating', score, details } = input ?? {};
    if (profileId && !store.getProfile(profileId) && !PRODUCTION_PROFILES[profileId]) throw new TypeError(`Unknown production profile: ${profileId}`);
    if (profileId && PRODUCTION_PROFILES[profileId] && !store.getProfile(profileId)) ensureProfiles();
    return store.recordPreference({ profileId, sampleId, context, action, score, details });
  }

  function updatePreferences(profileId, input) {
    const base = store.getProfile(profileId)?.settings ?? PRODUCTION_PROFILES[profileId];
    if (!base) throw new TypeError(`Unknown production profile: ${profileId}`);
    const learned = learnProductionPreferences({ density:base.density ?? 0.5, velocityScale:1 }, input);
    const saved = store.saveProfile({ id:profileId, name:profileId.replaceAll('-', ' '), description:'Production profile with explicit user preference updates', settings:{ ...base, density:learned.density, velocityScale:learned.velocityScale } });
    return saved;
  }

  function evaluate(plan, measurements, options) { return evaluateComposition(plan, measurements, options); }
  async function evaluateAudio(plan, path, { maxIterations = 1, feedback:humanFeedback = null, render, refine } = {}) {
    if (maxIterations > 1 && (typeof render !== 'function' || typeof refine !== 'function')) {
      throw new TypeError('Multiple evaluation passes require injected render and refine callbacks');
    }
    const measure = async (candidate, iteration) => {
      const renderedPath = typeof render === 'function' ? await render(candidate, iteration) : path;
      const features = await extractAudioFeaturesFromFile(renderedPath);
      return { peakDbfs:features.peak > 0 ? 20 * Math.log10(features.peak) : -120,
        silenceRatio:features.silenceRatio, detectedBpm:features.estimatedTempoBpm, durationSeconds:features.durationSeconds,
        extractor:`cinescore-wav-${features.version}` };
    };
    return runEvaluationLoop(plan, { measure, maxIterations, refine, feedback:humanFeedback });
  }

  return {
    root:sampleRoot, store, status, index, startIndex, jobStatus, cancelIndex, search:findCandidates, plan,
    feedback, updatePreferences, evaluate, evaluateAudio, listProfiles, searchKnowledge,
    planToOperations,
    close:() => store.close(),
  };
}
