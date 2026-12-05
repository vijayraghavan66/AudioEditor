import { Engine } from './engine.js';

const OSCILLATORS = new Set(['sine', 'triangle', 'square', 'sawtooth']);
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** Build an isolated, MIDI-only project that cannot alter the saved timeline. */
export function planPreviewProject(plan, { maxDuration = 30 } = {}) {
  if (!plan || !Array.isArray(plan.tracks) || !plan.tracks.length) throw new TypeError('A composition plan with MIDI tracks is required');
  if (!Number.isFinite(maxDuration) || maxDuration <= 0 || maxDuration > 30) throw new RangeError('Preview duration must be between 0 and 30 seconds');
  const sourceDuration = Number(plan.brief?.duration);
  if (!Number.isFinite(sourceDuration) || sourceDuration <= 0) throw new TypeError('Composition plan needs a valid duration');
  const duration = Math.min(sourceDuration, maxDuration);
  const tracks = plan.tracks.slice(0, 16).map((track, index) => {
    const instrument = OSCILLATORS.has(track.instrument) ? track.instrument : 'sine';
    const notes = (Array.isArray(track.notes) ? track.notes : []).filter(note =>
      Number.isFinite(note?.pitch) && Number.isFinite(note?.start) && Number.isFinite(note?.duration)
      && note.start < duration && note.start + note.duration > 0)
      .map((note, noteIndex) => ({
        id: String(note.id ?? `preview-${index}-${noteIndex}`), pitch: clamp(Math.round(note.pitch), 0, 127),
        start: clamp(note.start, 0, duration), duration: clamp(note.duration, 0.005, duration),
        velocity: clamp(Number.isFinite(note.velocity) ? note.velocity : 0.5, 0.05, 1),
      }));
    return {
      id: String(track.id ?? `preview-track-${index}`), name: String(track.name ?? `Track ${index + 1}`),
      kind: 'midi', instrument, gain: clamp(Number.isFinite(track.gain) ? track.gain : 0.6, 0, 1),
      pan: 0, mute: false, solo: false, bus: null, fx: [], clips: [], notes,
    };
  });
  return {
    name: `${String(plan.brief?.title ?? 'Music Director preview').slice(0, 100)} · audition`,
    bpm: clamp(Number.isFinite(plan.brief?.bpm) ? plan.brief.bpm : 96, 20, 300),
    key: String(plan.brief?.key ?? 'C'), fps: 24, duration, tracks,
    markers: [], loop: null, master: 0.8, video: null, buses: [],
  };
}

/** Render locally through the same CPU/Web Audio renderer used by the DAW. */
export async function renderPlanPreview(plan, { engine = new Engine(), maxDuration = 30 } = {}) {
  const project = planPreviewProject(plan, { maxDuration });
  const buffer = await engine.render(0, project.duration, { project });
  return { buffer, project, truncated: Number(plan.brief.duration) > project.duration };
}
