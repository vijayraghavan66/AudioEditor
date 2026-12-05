import { createCompositionPlan, PRODUCTION_PROFILES } from './music-director.mjs';
import { writeMidi } from '../../public/formats.js';

const ENGINE_ID = /^[a-z][a-z0-9._-]{0,63}$/;
const ASSET_ID = /^[a-f0-9]{64}$/;
const MAX_TRACKS = 64;
const MAX_NOTES = 50_000;
const MAX_RENDER_BYTES = 128 * 1024 * 1024;
const DEFAULT_PROFILE = PRODUCTION_PROFILES['cinematic-reveal'];

function checkAbort(signal) {
  if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
}

function validatePlan(plan) {
  if (!plan || typeof plan !== 'object' || Array.isArray(plan) || plan.schemaVersion !== 1
      || !plan.brief || typeof plan.brief !== 'object' || !Number.isFinite(plan.brief.duration)
      || plan.brief.duration <= 0 || plan.brief.duration > 600 || !Array.isArray(plan.tracks)
      || plan.tracks.length < 1 || plan.tracks.length > MAX_TRACKS) {
    throw new TypeError('Film provider must return a bounded editable CineScore plan');
  }
  let noteCount = 0;
  const trackIds = new Set();
  for (const [trackIndex, track] of plan.tracks.entries()) {
    if (!track || typeof track !== 'object' || typeof track.id !== 'string' || !track.id
        || trackIds.has(track.id) || typeof track.name !== 'string' || track.name.length > 120
        || !Array.isArray(track.notes)) throw new TypeError(`Film plan track ${trackIndex} is invalid`);
    trackIds.add(track.id);
    for (const [noteIndex, note] of track.notes.entries()) {
      noteCount++;
      if (!note || !Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127
          || !Number.isFinite(note.start) || note.start < 0
          || !Number.isFinite(note.duration) || note.duration <= 0
          || note.start + note.duration > plan.brief.duration + 0.001
          || !Number.isFinite(note.velocity) || note.velocity < 0 || note.velocity > 1) {
        throw new TypeError(`Film plan note ${trackIndex}:${noteIndex} is invalid`);
      }
    }
  }
  if (noteCount > MAX_NOTES) throw new RangeError(`Film plan exceeds ${MAX_NOTES} notes`);
  if (!Array.isArray(plan.cuePoints) || plan.cuePoints.length > 128
      || plan.cuePoints.some(cue => !cue || typeof cue.name !== 'string' || !Number.isFinite(cue.time)
        || cue.time < 0 || cue.time > plan.brief.duration)) throw new TypeError('Film plan cue points are invalid');
  return plan;
}

function normalizeProviders(providers) {
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) throw new TypeError('providers must be a registry object');
  const entries = Object.entries(providers);
  if (entries.length > 32) throw new RangeError('At most 32 composition providers may be registered');
  for (const [id, provider] of entries) {
    if (!ENGINE_ID.test(id) || !provider || typeof provider !== 'object') throw new TypeError(`Invalid composition provider: ${id}`);
    const capabilities = Array.isArray(provider.capabilities) ? provider.capabilities : [];
    if (typeof provider.compose !== 'function' && typeof provider.generateNotes !== 'function') throw new TypeError(`Provider ${id} must implement compose() or generateNotes()`);
    if (capabilities.length && !capabilities.includes('compose') && !capabilities.includes('symbolic-notes')) throw new TypeError(`Provider ${id} does not declare symbolic composition capability`);
  }
  return providers;
}

function selectCompositionProvider(providers, requestedId = 'deterministic-cpu') {
  if (!ENGINE_ID.test(requestedId)) throw new TypeError('Invalid composition provider ID');
  const provider = providers[requestedId];
  if (!provider) throw new Error(`Composition provider "${requestedId}" is not configured`);
  return { id: requestedId, provider };
}

function applySampleMappings(plan, mappings) {
  if (mappings == null) return [];
  if (!Array.isArray(mappings) || mappings.length > MAX_TRACKS) throw new TypeError('Sample resolver must return a bounded mapping array');
  const tracks = new Map(plan.tracks.map(track => [track.id, track]));
  const seen = new Set();
  for (const mapping of mappings) {
    if (!mapping || typeof mapping.trackId !== 'string' || seen.has(mapping.trackId)) throw new TypeError('Sample mappings must have unique track IDs');
    seen.add(mapping.trackId);
    const track = tracks.get(mapping.trackId);
    if (!track) throw new TypeError(`Sample resolver returned an unknown track: ${mapping.trackId}`);
    const zones = mapping.zones ?? (mapping.zone ? [mapping.zone] : []);
    if (!Array.isArray(zones) || zones.length < 1 || zones.length > 128) throw new TypeError(`Sample mapping for ${mapping.trackId} must contain 1–128 zones`);
    for (const zone of zones) {
      if (!zone || !ASSET_ID.test(String(zone.asset ?? '')) || !Number.isInteger(zone.pitch) || zone.pitch < 0 || zone.pitch > 127) {
        throw new TypeError(`Sample mapping for ${mapping.trackId} contains an invalid registered asset zone`);
      }
      if (zone.lowPitch !== undefined && (!Number.isInteger(zone.lowPitch) || zone.lowPitch < 0 || zone.lowPitch > zone.pitch)
          || zone.highPitch !== undefined && (!Number.isInteger(zone.highPitch) || zone.highPitch < zone.pitch || zone.highPitch > 127)
          || zone.velocityLow !== undefined && (!Number.isFinite(zone.velocityLow) || zone.velocityLow < 0 || zone.velocityLow > 1)
          || zone.velocityHigh !== undefined && (!Number.isFinite(zone.velocityHigh) || zone.velocityHigh < 0 || zone.velocityHigh > 1)) {
        throw new TypeError(`Sample mapping for ${mapping.trackId} contains an invalid key/velocity range`);
      }
    }
    track.instrument = 'sample';
    track.sampleMap = structuredClone(zones);
  }
  return structuredClone(mappings);
}

/**
 * Create a production pipeline around injected composition, local sample, and render adapters.
 * Providers can be symbolic models or deterministic planners; renderers are independent from
 * composers so Muser, CineScore's renderer, or a future adapter can be selected separately.
 */
export function createFilmProductionPipeline({
  providers,
  renderers = {},
  defaultProviderId = null,
  defaultRendererId = null,
  planBuilder = createCompositionPlan,
  planValidator = validatePlan,
  sampleResolver = null,
  midiWriter = writeMidi,
  maxRenderBytes = MAX_RENDER_BYTES,
} = {}) {
  const compositionProviders = normalizeProviders(providers);
  if (!renderers || typeof renderers !== 'object' || Array.isArray(renderers) || Object.keys(renderers).length > 32) throw new TypeError('renderers must be a bounded registry object');
  for (const [id, renderer] of Object.entries(renderers)) {
    if (!ENGINE_ID.test(id) || !renderer || typeof renderer.render !== 'function') throw new TypeError(`Renderer ${id} must implement render(plan, context)`);
  }
  if (defaultRendererId !== null && !renderers[defaultRendererId]) throw new TypeError(`Default renderer "${defaultRendererId}" is not configured`);
  if (typeof planBuilder !== 'function' || typeof planValidator !== 'function' || typeof midiWriter !== 'function') throw new TypeError('planBuilder, planValidator, and midiWriter must be functions');
  if (sampleResolver !== null && typeof sampleResolver !== 'function') throw new TypeError('sampleResolver must be a function when provided');
  if (!Number.isInteger(maxRenderBytes) || maxRenderBytes < 1 || maxRenderBytes > MAX_RENDER_BYTES) throw new RangeError(`maxRenderBytes must be from 1 to ${MAX_RENDER_BYTES}`);

  const publicProviders = Object.keys(compositionProviders).sort().map(id => ({
    id, name: String(compositionProviders[id].name ?? id).slice(0, 100),
    capabilities: [...new Set(compositionProviders[id].capabilities ?? ['symbolic-notes'])].slice(0, 24),
  }));
  const selectedDefaultProvider = defaultProviderId ?? Object.keys(compositionProviders).sort()[0];
  if (selectedDefaultProvider && !compositionProviders[selectedDefaultProvider]) throw new TypeError(`Default provider "${selectedDefaultProvider}" is not configured`);

  async function compose({ brief, providerId = selectedDefaultProvider, rendererId = defaultRendererId, profileId = 'cinematic-reveal', profile = DEFAULT_PROFILE, seed = 1, sampleLimit = 8, signal, onProgress } = {}) {
    if (!brief || typeof brief !== 'object') throw new TypeError('brief is required');
    checkAbort(signal);
    const selected = selectCompositionProvider(compositionProviders, providerId);
    const emit = async (stage, message, progress) => {
      checkAbort(signal);
      await onProgress?.({ stage, message, progress });
      checkAbort(signal);
    };
    await emit('composition', `Composing with ${selected.provider.name ?? selected.id}`, 0.08);
    let plan;
    if (typeof selected.provider.compose === 'function') {
      const output = await selected.provider.compose({ brief: structuredClone(brief), profileId, profile: structuredClone(profile), seed, signal,
        onProgress: progress => onProgress?.({ stage: 'composition', providerId: selected.id, ...progress }) });
      checkAbort(signal);
      plan = output?.plan ?? output;
    } else {
      plan = await planBuilder(brief, {
        profileId, profile, seed, sampleLimit,
        symbolicProvider: input => selected.provider.generateNotes(input, { signal,
          onProgress: progress => onProgress?.({ stage: 'composition', providerId: selected.id, ...progress }) }),
      });
    }
    const validated = await planValidator(plan, { providerId: selected.id, signal });
    if (validated === false) throw new TypeError(`Composition provider ${selected.id} returned an invalid film plan`);
    plan = structuredClone(validated && typeof validated === 'object' ? validated : plan);
    validatePlan(plan);

    let mappings = [];
    if (sampleResolver) {
      await emit('sample-mapping', 'Matching editable tracks to the local sample library', 0.62);
      mappings = await sampleResolver(structuredClone(plan), { providerId: selected.id, signal, onProgress });
      checkAbort(signal);
      mappings = applySampleMappings(plan, mappings);
      plan = structuredClone(await planValidator(plan, { providerId: selected.id, signal }));
      validatePlan(plan);
    }

    const notes = plan.tracks.flatMap(track => track.notes);
    const midi = await midiWriter(notes, plan.brief.bpm);
    if (!(midi instanceof Uint8Array) || midi.byteLength < 14 || midi.byteLength > 16 * 1024 * 1024) throw new TypeError('MIDI exporter returned invalid or oversized bytes');

    let rendered = null;
    if (rendererId !== null) {
      if (typeof rendererId !== 'string' || !ENGINE_ID.test(rendererId)) throw new TypeError('Invalid renderer ID');
      const renderer = renderers[rendererId];
      if (!renderer) throw new Error(`Audio renderer "${rendererId}" is not configured`);
      await emit('rendering', `Rendering with ${renderer.name ?? rendererId}`, 0.82);
      rendered = await renderer.render(structuredClone(plan), { providerId: selected.id, signal,
        onProgress: progress => onProgress?.({ stage: 'rendering', rendererId, ...progress }) });
      checkAbort(signal);
      const bytes = rendered?.audio ?? rendered?.bytes;
      if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12 || bytes.byteLength > maxRenderBytes) throw new TypeError('Audio renderer returned missing, invalid, or oversized audio bytes');
      rendered = { ...rendered, audio: Buffer.from(bytes), rendererId, rendererName: String(renderer.name ?? rendererId).slice(0, 100) };
    }
    await emit('ready', 'Editable composition and render are ready for review', 1);
    return {
      providerId: selected.id, providerName: String(selected.provider.name ?? selected.id).slice(0, 100),
      rendererId: rendered?.rendererId ?? null, plan, midi: Buffer.from(midi), sampleMappings: mappings, render: rendered,
    };
  }

  return Object.freeze({ providers: publicProviders, rendererIds: Object.keys(renderers).sort(), compose });
}

export const filmProductionPipelineLimits = Object.freeze({ maxProviders: 32, maxRenderers: 32, maxTracks: MAX_TRACKS, maxNotes: MAX_NOTES, maxRenderBytes: MAX_RENDER_BYTES });
