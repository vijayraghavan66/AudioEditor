import { createHash } from 'node:crypto';
import { createRagaAwareMotif, validateIndianMusicRequest } from './indian-music.mjs';

const LIMITS = Object.freeze({ duration: 600, bpmMin: 20, bpmMax: 300, noteMax: 4096, cueMax: 128 });
const NOTE_NAMES = Object.freeze(['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']);
const SCALES = Object.freeze({
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  dorian: [0, 2, 3, 5, 7, 9, 10],
  phrygian: [0, 1, 3, 5, 7, 8, 10],
  harmonicMinor: [0, 2, 3, 5, 7, 8, 11],
  pentatonicMinor: [0, 3, 5, 7, 10],
});

export const PRODUCTION_PROFILES = Object.freeze({
  'cinematic-reveal': Object.freeze({
    id: 'cinematic-reveal', tempo: 96, key: 'D', scale: 'phrygian',
    instruments: Object.freeze({ motif: 'triangle', pulse: 'sawtooth', bed: 'sine' }),
    sampleTags: Object.freeze(['cinematic', 'impact', 'percussion', 'brass']),
    density: 0.52, register: 4, tensionShape: 'rising',
  }),
  'dark-minimal': Object.freeze({
    id: 'dark-minimal', tempo: 82, key: 'D', scale: 'minor',
    instruments: Object.freeze({ motif: 'square', pulse: 'triangle', bed: 'sine' }),
    sampleTags: Object.freeze(['dark', 'low', 'sparse', 'texture']),
    density: 0.3, register: 3, tensionShape: 'restrained',
  }),
  'hybrid-action': Object.freeze({
    id: 'hybrid-action', tempo: 112, key: 'E', scale: 'dorian',
    instruments: Object.freeze({ motif: 'sawtooth', pulse: 'square', bed: 'triangle' }),
    sampleTags: Object.freeze(['action', 'drums', 'brass', 'rhythm']),
    density: 0.72, register: 4, tensionShape: 'waves',
  }),
});

/** Apply explicit, structured human corrections as bounded preference updates. */
export function learnProductionPreferences(preferences = {}, feedback = {}) {
  if (!preferences || typeof preferences !== 'object' || !feedback || typeof feedback !== 'object') throw new TypeError('preferences and feedback must be objects');
  const next = {
    density: clamp(finite(preferences.density) ? preferences.density : 0.5, 0.1, 1.5),
    velocityScale: clamp(finite(preferences.velocityScale) ? preferences.velocityScale : 1, 0.25, 1.5),
  };
  const learned = [];
  for (const [field, delta] of [['density', 0.08], ['intensity', 0.08]]) {
    const value = feedback[field];
    if (value === 'more' || value === 'increase') {
      if (field === 'density') next.density = clamp(next.density + delta, 0.1, 1.5);
      else next.velocityScale = clamp(next.velocityScale + delta, 0.25, 1.5);
      learned.push({ preference: field, direction: 'up', source: 'explicit-human-feedback' });
    } else if (value === 'less' || value === 'decrease') {
      if (field === 'density') next.density = clamp(next.density - delta, 0.1, 1.5);
      else next.velocityScale = clamp(next.velocityScale - delta, 0.25, 1.5);
      learned.push({ preference: field, direction: 'down', source: 'explicit-human-feedback' });
    }
  }
  return { ...next, learned };
}

function finite(value) { return typeof value === 'number' && Number.isFinite(value); }
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function stableId(prefix, value) {
  return `${prefix}-${createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16)}`;
}
export function compositionCueId(plan, cue) { return stableId('cue', [plan.id, cue]); }
function asSeconds(value, label, max = LIMITS.duration) {
  if (!finite(value) || value < 0 || value > max) throw new TypeError(`${label} must be between 0 and ${max} seconds`);
  return value;
}
function pitchClass(key) {
  const normalized = String(key).trim().replace('♭', 'b').replace('♯', '#').toUpperCase();
  const names = { C: 0, 'C#': 1, DB: 1, D: 2, 'D#': 3, EB: 3, E: 4, F: 5, 'F#': 6, GB: 6, G: 7, 'G#': 8, AB: 8, A: 9, 'A#': 10, BB: 10, B: 11 };
  if (!Object.hasOwn(names, normalized)) throw new TypeError(`Unsupported key: ${key}`);
  return names[normalized];
}
function interpolate(points, at) {
  if (at <= points[0].time) return points[0].level;
  for (let i = 1; i < points.length; i++) {
    if (at <= points[i].time) {
      const a = points[i - 1], b = points[i];
      const ratio = b.time === a.time ? 1 : (at - a.time) / (b.time - a.time);
      return a.level + (b.level - a.level) * ratio;
    }
  }
  return points.at(-1).level;
}

export function validateSceneBrief(brief) {
  if (!brief || typeof brief !== 'object' || Array.isArray(brief)) throw new TypeError('brief must be an object');
  const duration = asSeconds(brief.duration, 'duration');
  if (duration <= 0) throw new TypeError('duration must be greater than zero');
  const bpm = brief.bpm ?? PRODUCTION_PROFILES['cinematic-reveal'].tempo;
  if (!finite(bpm) || bpm < LIMITS.bpmMin || bpm > LIMITS.bpmMax) throw new TypeError(`bpm must be between ${LIMITS.bpmMin} and ${LIMITS.bpmMax}`);
  const indianMusic = validateIndianMusicRequest(brief.indianMusic);
  const key = indianMusic?.tonic.name ?? brief.key ?? PRODUCTION_PROFILES['cinematic-reveal'].key;
  pitchClass(key);
  const scale = brief.scale ?? PRODUCTION_PROFILES['cinematic-reveal'].scale;
  if (!Object.hasOwn(SCALES, scale)) throw new TypeError(`Unsupported scale: ${scale}`);
  const tension = brief.tension ?? [{ time: 0, level: 0.2 }, { time: duration, level: 0.9 }];
  if (!Array.isArray(tension) || tension.length < 2 || tension.length > 32) throw new TypeError('tension must contain 2–32 control points');
  let prior = -1;
  const curve = tension.map((point, index) => {
    if (!point || typeof point !== 'object') throw new TypeError(`tension[${index}] must be an object`);
    const time = asSeconds(point.time, `tension[${index}].time`);
    if (time > duration || time <= prior || !finite(point.level) || point.level < 0 || point.level > 1) throw new TypeError('tension points must be ordered within the scene with levels from 0 to 1');
    prior = time;
    return { time, level: point.level };
  });
  if (curve[0].time !== 0 || curve.at(-1).time !== duration) throw new TypeError('tension must start at 0 and end at scene duration');
  const cuePoints = brief.cuePoints ?? [];
  if (!Array.isArray(cuePoints) || cuePoints.length > LIMITS.cueMax) throw new TypeError(`cuePoints must be an array with at most ${LIMITS.cueMax} entries`);
  const cues = cuePoints.map((cue, index) => {
    if (!cue || typeof cue.name !== 'string' || !cue.name.trim() || cue.name.length > 120) throw new TypeError(`cuePoints[${index}].name must be a non-empty string up to 120 characters`);
    const time = asSeconds(cue.time, `cuePoints[${index}].time`);
    if (time > duration) throw new TypeError(`cuePoints[${index}].time is after the scene duration`);
    return { name: cue.name.trim(), time };
  });
  return {
    title: typeof brief.title === 'string' && brief.title.trim() ? brief.title.trim().slice(0, 120) : 'Untitled scene',
    description: typeof brief.description === 'string' ? brief.description.trim().slice(0, 2000) : '',
    duration, bpm, key, scale, indianMusic, tension: curve, cuePoints: cues,
  };
}

function makeNotes({ lane, brief, profile, preferences, random }) {
  const beat = 60 / brief.bpm;
  const bar = beat * 4;
  const root = pitchClass(brief.key);
  const intervals = brief.indianMusic
    ? brief.indianMusic.raga.notes.map(note => note.semitone)
    : SCALES[brief.scale];
  const notes = [];
  const laneRegister = lane === 'bed' ? 3 : lane === 'pulse' ? 2 : profile.register;
  const densityFactor = clamp(preferences.density ?? profile.density, 0.1, 1.5);
  const step = lane === 'motif' ? beat / 2 : lane === 'pulse' ? beat : bar / 2;
  const count = Math.min(LIMITS.noteMax, Math.ceil(brief.duration / step));
  for (let index = 0; index < count; index++) {
    const start = index * step;
    if (start >= brief.duration) break;
    const tension = interpolate(brief.tension, start);
    const phrasePhase = Math.floor(start / bar);
    const gate = lane === 'bed' ? 0.32 : lane === 'pulse' ? 0.45 : clamp((0.32 + tension * 0.55) * densityFactor, 0.08, 0.96);
    if (random() > gate) continue;
    const scalePosition = lane === 'pulse' ? 0 : Math.floor(random() * intervals.length);
    const octave = lane === 'bed' ? 0 : lane === 'pulse' ? -1 : (phrasePhase % 2 === 0 ? 1 : 0);
    const pitch = clamp(48 + root + intervals[scalePosition] + (laneRegister - 4 + octave) * 12, 0, 127);
    const remaining = brief.duration - start;
    const duration = lane === 'bed' ? Math.min(bar * 1.8, remaining) : lane === 'pulse' ? Math.min(beat * 0.72, remaining) : Math.min(step * (1 + tension), remaining);
    if (duration <= 0) continue;
    notes.push({ id: stableId(`note-${lane}`, [brief.title, lane, index, brief.bpm, brief.key, brief.scale]), pitch, start: round(start), duration: round(Math.min(remaining, Math.max(0.001, duration))), velocity: round(clamp((lane === 'bed' ? 0.22 : lane === 'pulse' ? 0.5 : 0.34 + tension * 0.52) * (preferences.velocityScale ?? 1), 0.05, 1)), role: lane, tension: round(tension) });
  }
  return notes;
}
function round(value) { return Math.round(value * 10000) / 10000; }
function seededRandom(seed) {
  let state = Number(seed) >>> 0;
  if (!state) state = 0x6d2b79f5;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

/** Create an editable, reproducible arrangement plan. Retrieval and symbolic providers are injected. */
export async function createCompositionPlan(briefInput, options = {}) {
  const brief = validateSceneBrief(briefInput);
  const profileId = options.profileId ?? 'cinematic-reveal';
  const profile = options.profile ?? PRODUCTION_PROFILES[profileId];
  if (!profile || typeof profile !== 'object') throw new TypeError(`Unknown production profile: ${profileId}`);
  const seed = Number.isInteger(options.seed) ? options.seed : 1;
  const preferences = options.preferences ?? {};
  const random = seededRandom(seed);
  const lanes = ['bed', 'pulse', 'motif'];
  let tracks = lanes.map(lane => ({
    id: stableId('track', [brief.title, lane, seed]),
    name: lane === 'bed' ? 'Harmonic bed' : lane === 'pulse' ? 'Low pulse' : 'Reveal motif',
    kind: 'midi', instrument: profile.instruments?.[lane] ?? (lane === 'bed' ? 'sine' : 'triangle'),
    gain: lane === 'bed' ? 0.4 : lane === 'pulse' ? 0.65 : 0.7,
    role: lane, notes: makeNotes({ lane, brief, profile, preferences, random }),
  }));
  let indianMeter = null;
  if (brief.indianMusic) {
    const motif = createRagaAwareMotif({ duration: brief.duration, bpm: brief.bpm, indianMusic: brief.indianMusic, seed,
      tonicMidi: 60 + pitchClass(brief.indianMusic.tonic.name) });
    const motifTrack = tracks.find(track => track.role === 'motif');
    motifTrack.notes = motif.notes;
    motifTrack.musicalConstraints = motif.constraints;
    indianMeter = motif.meter;
  }
  if (typeof options.symbolicProvider === 'function') {
    const supplied = await options.symbolicProvider({ brief, profile, seed, tracks: structuredClone(tracks) });
    if (supplied !== undefined && supplied !== null) tracks = mergeSymbolicTracks(tracks, supplied, brief);
  }
  let samples = [];
  if (typeof options.sampleSearch === 'function') {
    const found = await options.sampleSearch({
      query: brief.description || brief.title, tags: [...(profile.sampleTags ?? [])], bpm: brief.bpm,
      key: brief.key, scale: brief.scale, duration: brief.duration, limit: options.sampleLimit ?? 8,
      indianMusic: brief.indianMusic ? { system: brief.indianMusic.system, raga: brief.indianMusic.raga.id,
        tala: brief.indianMusic.tala.id, tonic: brief.indianMusic.tonic.name,
        instrumentHints: brief.indianMusic.instrumentHints } : null,
    });
    if (!Array.isArray(found)) throw new TypeError('sampleSearch must return an array');
    samples = found.slice(0, options.sampleLimit ?? 8).map((sample, index) => normalizeSample(sample, index, brief, profile));
  }
  const peakTension = brief.tension.reduce((best, point) => point.level > best.level ? point : best, brief.tension[0]);
  const cues = [...brief.cuePoints];
  if (cues.length === 0) cues.push({ name: 'Peak tension', time: round(peakTension.time) });
  return {
    schemaVersion: 1,
    id: stableId('plan', [brief, profile.id ?? profileId, seed]),
    seed, brief, profile: profile.id ?? profileId,
    musicContext: brief.indianMusic ? {
      system: brief.indianMusic.system, tonic: brief.indianMusic.tonic.name,
      raga: { id: brief.indianMusic.raga.id, name: brief.indianMusic.raga.name, arohana: [...brief.indianMusic.raga.arohana], avarohana: [...brief.indianMusic.raga.avarohana], swaras: [...brief.indianMusic.raga.notes], provenance: brief.indianMusic.raga.provenance },
      tala: { id: brief.indianMusic.tala.id, name: brief.indianMusic.tala.name, matras: brief.indianMusic.tala.matras, vibhag: [...brief.indianMusic.tala.vibhag], markers: structuredClone(brief.indianMusic.tala.markers), cycleSeconds: indianMeter?.cycleSeconds },
      instrumentHints: brief.indianMusic.instrumentHints.map(item => ({ ...item })),
      source: brief.indianMusic.source, confidence: brief.indianMusic.confidence, limitations: [...brief.indianMusic.limitations],
    } : null,
    preferences: { density: preferences.density ?? profile.density, velocityScale: preferences.velocityScale ?? 1 },
    tracks, samples, cuePoints: cues,
    decisions: [
      `Used ${brief.key} ${brief.scale} at ${brief.bpm} BPM for the requested scene.`,
      `Shaped note density and velocity from ${brief.tension.length} tension control points.`,
      ...(brief.indianMusic ? [`Constrained the motif to the ${brief.indianMusic.raga.name} starter swaras and ${brief.indianMusic.tala.name} cycle; expressive ornamentation is not modeled.`] : []),
      samples.length ? `Retrieved ${samples.length} local sample candidate(s); each retains its catalog identity.` : 'No sample retriever was provided; the plan uses editable MIDI tracks only.',
    ],
    evaluation: { iteration: 0, status: 'planned', measurements: null, findings: [] },
  };
}

function normalizeSample(sample, index, brief, profile) {
  if (!sample || typeof sample !== 'object') throw new TypeError(`sampleSearch result ${index} must be an object`);
  const id = sample.id ?? sample.assetId;
  if (typeof id !== 'string' || !id.trim()) throw new TypeError(`sampleSearch result ${index} needs a stable id`);
  return {
    id, name: typeof sample.name === 'string' ? sample.name : id,
    score: finite(sample.score) ? clamp(sample.score, 0, 1) : 0,
    role: sample.role ?? sample.instrument ?? 'texture',
    tags: Array.isArray(sample.tags) ? sample.tags.filter(x => typeof x === 'string') : [],
    bpm: finite(sample.bpm) ? sample.bpm : null,
    key: typeof sample.key === 'string' ? sample.key : null,
    compatibility: {
      tempoRatio: finite(sample.bpm) && sample.bpm > 0 ? round(Math.min(sample.bpm, brief.bpm) / Math.max(sample.bpm, brief.bpm)) : null,
      keyMatch: typeof sample.key === 'string' ? pitchClass(sample.key) === pitchClass(brief.key) : null,
      profileTags: (profile.sampleTags ?? []).filter(tag => (sample.tags ?? []).includes(tag)),
    },
  };
}

function mergeSymbolicTracks(existing, supplied, brief) {
  if (!Array.isArray(supplied)) throw new TypeError('symbolicProvider must return an array of tracks');
  const result = existing.map(track => ({ ...track, notes: [...track.notes] }));
  for (const [trackIndex, incoming] of supplied.entries()) {
    if (!incoming || !Array.isArray(incoming.notes)) throw new TypeError(`symbolicProvider track ${trackIndex} must contain notes`);
    const target = incoming.role ? result.find(track => track.role === incoming.role) : null;
    const safeNotes = incoming.notes.map((note, index) => {
      if (!finite(note.pitch) || !Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127) throw new TypeError(`symbolicProvider note ${index} has an invalid pitch`);
      const start = asSeconds(note.start, `symbolicProvider note ${index} start`);
      const duration = asSeconds(note.duration, `symbolicProvider note ${index} duration`);
      if (duration <= 0 || start + duration > brief.duration + 0.001) throw new TypeError(`symbolicProvider note ${index} exceeds scene duration`);
      if (brief.indianMusic) {
        const tonic = pitchClass(brief.indianMusic.tonic.name);
        const allowed = brief.indianMusic.raga.notes.some(swara => (tonic + swara.semitone) % 12 === note.pitch % 12);
        if (!allowed) throw new TypeError(`symbolicProvider note ${index} pitch is outside the selected raga swara set`);
        const grid = 60 / brief.bpm / 2;
        if (Math.abs(start / grid - Math.round(start / grid)) > 0.001) throw new TypeError(`symbolicProvider note ${index} start is not aligned to the tala subdivision grid`);
      }
      return { id: stableId('provider-note', [trackIndex, index, note]), pitch: note.pitch, start, duration, velocity: finite(note.velocity) ? clamp(note.velocity, 0.05, 1) : 0.6, role: incoming.role ?? 'provider' };
    });
    if (target) target.notes = safeNotes;
    else result.push({
      id: stableId('provider-track', incoming.name ?? trackIndex), name: String(incoming.name ?? `Generated lane ${trackIndex + 1}`).slice(0, 120),
      kind: 'midi', instrument: ['sine', 'triangle', 'square', 'sawtooth'].includes(incoming.instrument) ? incoming.instrument : 'triangle',
      gain: 0.6, role: incoming.role ?? 'provider', notes: safeNotes,
    });
  }
  return result;
}

/** Convert a plan to existing revision-safe apply_edits operations. */
export function planToOperations(plan, { name = plan.brief.title, includeSession = true } = {}) {
  if (!plan || plan.schemaVersion !== 1 || !Array.isArray(plan.tracks)) throw new TypeError('Unsupported composition plan');
  const operations = [];
  if (includeSession) operations.push({ op: 'set_session', name: String(name).slice(0, 256), key: plan.brief.key, bpm: plan.brief.bpm, duration: plan.brief.duration });
  for (const track of plan.tracks) {
    if (track.kind !== 'midi') continue;
    operations.push({ op: 'add_track', id: track.id, name: track.name, kind: 'midi', instrument: track.instrument,
      ...(track.sampleMap?.length?{sampleMap:track.sampleMap}:{}) });
    operations.push({ op: 'mix_track', track: track.id, gain: track.gain });
    for (const note of track.notes) {
      operations.push({ op: 'add_note', track: track.id, id: note.id, pitch: note.pitch, start: note.start, duration: note.duration, velocity: note.velocity });
    }
  }
  for (const cue of plan.cuePoints) operations.push({ op: 'add_cue', id: compositionCueId(plan, cue), name: cue.name, time: cue.time });
  if (operations.length > 512) throw new RangeError(`Composition plan has ${operations.length} edits; the Studio accepts at most 512 per batch`);
  return operations;
}

/** Interpret only supplied measurements; it cannot certify subjective listening quality. */
export function evaluateComposition(plan, measurements, { feedback = null, iteration = 0 } = {}) {
  if (!plan || plan.schemaVersion !== 1) throw new TypeError('Unsupported composition plan');
  if (!measurements || typeof measurements !== 'object') throw new TypeError('measurements must be an object from a local renderer or analyzer');
  const findings = [];
  const threshold = { peakDbfs: -1, silenceRatio: 0.18, tempoToleranceBpm: 4 };
  if (finite(measurements.peakDbfs) && measurements.peakDbfs > threshold.peakDbfs) findings.push({ code: 'peak_high', severity: 'warning', measured: measurements.peakDbfs, target: threshold.peakDbfs, action: 'Lower track gain or master level, then render and measure again.' });
  if (finite(measurements.silenceRatio) && measurements.silenceRatio > threshold.silenceRatio) findings.push({ code: 'silence_gaps', severity: 'warning', measured: measurements.silenceRatio, target: threshold.silenceRatio, action: 'Review the scene arc and sustain or add material across unintended gaps.' });
  if (finite(measurements.detectedBpm) && Math.abs(measurements.detectedBpm - plan.brief.bpm) > threshold.tempoToleranceBpm) findings.push({ code: 'tempo_mismatch', severity: 'info', measured: measurements.detectedBpm, target: plan.brief.bpm, action: 'Check the estimator and retime rhythmic sample layers before accepting the cue.' });
  if (finite(measurements.integratedLufs) && (measurements.integratedLufs < -30 || measurements.integratedLufs > -8)) findings.push({ code: 'loudness_outside_working_range', severity: 'info', measured: measurements.integratedLufs, target: [-30, -8], action: 'Check the intended delivery target and gain staging.' });
  const normalizedFeedback = typeof feedback === 'string' && feedback.trim() ? feedback.trim().slice(0, 500) : null;
  if (normalizedFeedback) findings.push({ code: 'human_feedback', severity: 'input', text: normalizedFeedback, action: 'Translate this note into an explicit preference or arrangement edit before the next iteration.' });
  const objectivePass = findings.every(item => item.severity === 'info');
  return {
    ...plan,
    evaluation: { iteration, status: objectivePass ? 'measured-within-heuristics' : 'needs-review', measurements: { ...measurements }, findings },
  };
}

/** Run a bounded measurement/refinement loop. Rendering and optional refinement are injected by the caller. */
export async function runEvaluationLoop(plan, { measure, refine, maxIterations = 2, feedback = null } = {}) {
  if (typeof measure !== 'function') throw new TypeError('measure must be an injected async function');
  if (refine !== undefined && typeof refine !== 'function') throw new TypeError('refine must be an injected async function');
  if (!Number.isInteger(maxIterations) || maxIterations < 1 || maxIterations > 8) throw new TypeError('maxIterations must be an integer from 1 to 8');
  let current = structuredClone(plan);
  const passes = [];
  for (let iteration = 1; iteration <= maxIterations; iteration++) {
    const measurements = await measure(structuredClone(current), iteration);
    current = evaluateComposition(current, measurements, { feedback: iteration === 1 ? feedback : null, iteration });
    passes.push({ iteration, measurements: { ...measurements }, findings: current.evaluation.findings });
    if (current.evaluation.status === 'measured-within-heuristics') break;
    if (!refine || iteration === maxIterations) break;
    const next = await refine({ plan: structuredClone(current), findings: current.evaluation.findings, iteration });
    if (!next || next.schemaVersion !== 1 || JSON.stringify(next.brief) !== JSON.stringify(plan.brief) || !Array.isArray(next.tracks)) {
      throw new TypeError('refine must return a schemaVersion 1 plan for the same scene brief');
    }
    current = next;
  }
  current.evaluation = { ...current.evaluation, passes, exhausted: current.evaluation.status !== 'measured-within-heuristics' && passes.length === maxIterations };
  return current;
}
