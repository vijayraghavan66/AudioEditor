import { inferInstrumentMetadata, mapMidiProgram, rankCompatibleSamples } from './instrument-mapping.mjs';

const HASH = /^[a-f0-9]{64}$/;
const boundedInt = (value, fallback, min, max) => Number.isInteger(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : fallback;
const sortedUnique = values => [...new Set(values)].sort((a, b) => a - b);

function noteSummary(notes = []) {
  const valid = notes.filter(note => Number.isInteger(note?.pitch) && note.pitch >= 0 && note.pitch <= 127);
  if (!valid.length) return { pitchRange: null, rootPitch: 60, articulations: [] };
  const pitches = valid.map(note => note.pitch).sort((a, b) => a - b);
  return {
    pitchRange: [pitches[0], pitches.at(-1)],
    rootPitch: pitches[Math.floor(pitches.length / 2)],
    articulations: [...new Set(valid.map(note => String(note.articulation ?? '').trim().toLowerCase()).filter(Boolean))].sort(),
  };
}

function candidateMetadata(candidate) {
  const inferred = candidate.inferredInstrument ?? inferInstrumentMetadata({
    name: candidate.name,
    family: candidate.family ?? candidate.metadata?.family,
    roles: candidate.roles ?? candidate.metadata?.roles,
    tags: candidate.tags ?? candidate.metadata?.tags,
    pitchRange: candidate.pitchRange ?? candidate.metadata?.pitchRange,
    articulations: candidate.articulations ?? candidate.metadata?.articulations,
  });
  return {
    catalogueId: candidate.catalogueId ?? candidate.id,
    ...candidate,
    id: candidate.contentId ?? candidate.sha256 ?? candidate.id,
    family: candidate.family ?? inferred.family,
    roles: candidate.roles ?? inferred.roles,
    pitchRange: candidate.pitchRange ?? inferred.pitchRange,
    articulations: candidate.articulations ?? inferred.articulations,
    tags: candidate.tags ?? inferred.tags,
  };
}

/**
 * Rank catalogue matches for generated or imported MIDI tracks without opening audio.
 * Candidate references remain stable by content hash; assetId is emitted only when
 * the sample has already been imported into the project's managed asset pool.
 */
export function recommendTrackSampleMappings({ tracks = [], candidates = [], limitPerTrack = 5, profile = {} } = {}) {
  if (!Array.isArray(tracks) || tracks.length > 128) throw new TypeError('tracks must be a bounded array');
  if (!Array.isArray(candidates) || candidates.length > 10000) throw new TypeError('candidates must be a bounded array');
  const limit = boundedInt(limitPerTrack, 5, 1, 20);
  const catalogue = candidates.map(candidateMetadata).filter(candidate => HASH.test(String(candidate.contentId ?? candidate.sha256 ?? candidate.id ?? '')));

  return tracks.map((track, index) => {
    const notes = Array.isArray(track?.notes) ? track.notes : [];
    const summary = noteSummary(notes);
    const program = Number.isInteger(track?.midiProgram) ? track.midiProgram : Number.isInteger(track?.program) ? track.program : undefined;
    const gm = program === undefined ? null : mapMidiProgram(program);
    const family = track?.instrumentFamily ?? track?.family ?? gm?.family;
    const roles = track?.roles ?? (track?.role ? [track.role] : gm?.roles ?? []);
    const target = {
      ...(program === undefined ? {} : { program }),
      ...(family ? { family } : {}), roles,
      ...(summary.pitchRange ? { pitchRange: summary.pitchRange } : {}),
      ...(track?.articulation ? { articulation: track.articulation } : {}),
      ...(track?.key ? { key: track.key } : {}), ...(track?.scale ? { scale: track.scale } : {}),
      ...(track?.genre ? { genre: track.genre } : {}), ...(track?.scene ? { scene: track.scene } : {}),
    };
    const ranked = rankCompatibleSamples({ target, candidates: catalogue, profile, limit });
    return {
      trackId: String(track?.id ?? `track-${index + 1}`),
      trackName: String(track?.name ?? `Track ${index + 1}`),
      target: { ...target, ...(gm ? { instrumentName: gm.name } : {}) },
      noteCount: notes.length,
      recommendations: ranked.map(({ candidate, score, confidence, components, reasons }) => {
        const contentId = candidate.contentId ?? candidate.sha256 ?? candidate.id;
        const assetId = HASH.test(String(candidate.assetId ?? '')) ? candidate.assetId : null;
        const pitchRange = candidate.pitchRange ?? null;
        const rootPitch = boundedInt(candidate.rootPitch, summary.rootPitch, 0, 127);
        const compatibleArticulations = summary.articulations.length
          ? summary.articulations.filter(value => (candidate.articulations ?? []).includes(value))
          : [];
        return {
          contentId, catalogueId:candidate.catalogueId??candidate.id, name: String(candidate.name ?? 'Untitled sample'),
          ...(assetId ? { assetId } : {}), score, confidence, components, reasons,
          family: candidate.family ?? 'unknown', roles: candidate.roles ?? [],
          pitchRange, rootPitch, compatibleArticulations,
          ...(assetId ? { zone: { asset: assetId, pitch: rootPitch, ...(pitchRange ? { keyRange: pitchRange } : {}) } } : {}),
          requiresImport: !assetId,
        };
      }),
      ...(ranked[0] ? { suggestedContentId: ranked[0].candidate.contentId ?? ranked[0].candidate.sha256 ?? ranked[0].candidate.id } : {}),
    };
  });
}

/** Return ready-to-apply sample zones for chosen registered catalogue entries. */
export function buildTrackSampleZones({ tracks = [], selections = [] } = {}) {
  const tracksById = new Map(tracks.map((track, index) => [String(track?.id ?? `track-${index + 1}`), track]));
  const output = [];
  for (const selection of selections) {
    const trackId = String(selection?.trackId ?? '');
    const track = tracksById.get(trackId);
    if (!track) throw new TypeError(`Unknown MIDI track: ${trackId}`);
    if (!HASH.test(String(selection.assetId ?? ''))) throw new TypeError('A registered sample assetId is required');
    const summary = noteSummary(Array.isArray(track.notes) ? track.notes : []);
    const low = boundedInt(selection.lowKey, summary.pitchRange?.[0] ?? 0, 0, 127);
    const high = boundedInt(selection.highKey, summary.pitchRange?.[1] ?? 127, low, 127);
    const pitch = boundedInt(selection.rootPitch, summary.rootPitch, 0, 127);
    output.push({ trackId, zone: {
      asset: selection.assetId, pitch, keyRange: [low, high],
      velocityRange: [boundedInt(selection.lowVelocity, 0, 0, 127), boundedInt(selection.highVelocity, 127, 0, 127)],
      ...(selection.articulation ? { articulation: String(selection.articulation).slice(0, 48) } : {}),
    } });
  }
  return output;
}
