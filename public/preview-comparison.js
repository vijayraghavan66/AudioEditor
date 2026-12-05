/**
 * Exclusive, level-matched audition for rendered audio elements and synthesized
 * AudioBuffers. Register all variants before calling play so the reference level
 * is calculated from the complete comparison set.
 *
 * No project data is mutated. AudioBuffer inputs may come from the MIDI preview
 * renderer; media elements may point at locally rendered WAV/MP3 previews.
 */

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function audioBufferRms(buffer) {
  if (!buffer || !Number.isInteger(buffer.numberOfChannels) || buffer.numberOfChannels < 1) {
    throw new TypeError('Expected an AudioBuffer-like object');
  }
  let sum = 0;
  let count = 0;
  for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
    const samples = buffer.getChannelData(channel);
    for (let i = 0; i < samples.length; i++) {
      const sample = Number(samples[i]) || 0;
      sum += sample * sample;
      count++;
    }
  }
  return count ? Math.sqrt(sum / count) : 0;
}

export function createPreviewComparison({
  audioContext = null,
  targetRms = null,
  maxBufferGain = 4,
  onChange = () => {},
} = {}) {
  const entries = new Map();
  let context = audioContext;
  let active = null;
  let generation = 0;
  let disposed = false;

  function assertLive() {
    if (disposed) throw new Error('Preview comparison has been disposed');
  }

  function rmsReference() {
    if (Number.isFinite(targetRms) && targetRms > 0) return targetRms;
    const values = [...entries.values()].map(entry => entry.rms).filter(value => Number.isFinite(value) && value > 0);
    if (!values.length) return null;
    // Geometric mean behaves more naturally when loudness differs by a factor.
    return Math.exp(values.reduce((sum, value) => sum + Math.log(value), 0) / values.length);
  }

  function gainFor(rms, peak = null) {
    const reference = rmsReference();
    if (!reference || !Number.isFinite(rms) || rms <= 0) return 1;
    const peakLimit = Number.isFinite(peak) && peak > 0 ? 0.98 / peak : Number.POSITIVE_INFINITY;
    return clamp(Math.min(reference / rms, peakLimit), 1 / maxBufferGain, maxBufferGain);
  }

  function pauseEntry(entry) {
    if (entry.kind === 'media') {
      entry.media.pause();
      entry.media.volume = entry.originalVolume;
      return;
    }
    if (entry.source) {
      try { entry.source.stop(); } catch { /* source may already have ended */ }
      try { entry.source.disconnect(); } catch { /* disconnect is idempotent in browsers */ }
      entry.source = null;
      entry.gain = null;
    }
  }

  function stop({ notify = true } = {}) {
    generation++;
    const previous = active;
    active = null;
    for (const entry of entries.values()) pauseEntry(entry);
    if (notify && previous) onChange({ type: 'stopped', id: previous.id });
  }

  function registerBuffer(id, buffer) {
    assertLive();
    if (!id || !buffer || typeof buffer.getChannelData !== 'function') throw new TypeError('A variant id and AudioBuffer are required');
    if (entries.has(String(id))) unregister(String(id));
    let peak = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const samples = buffer.getChannelData(channel);
      for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
    }
    entries.set(String(id), { id: String(id), kind: 'buffer', buffer, rms: audioBufferRms(buffer), peak, source: null, gain: null });
    return () => unregister(String(id));
  }

  function registerMediaElement(id, media, { rms = null } = {}) {
    assertLive();
    if (!id || !media || typeof media.play !== 'function' || typeof media.pause !== 'function') {
      throw new TypeError('A variant id and HTMLMediaElement are required');
    }
    if (entries.has(String(id))) unregister(String(id));
    entries.set(String(id), {
      id: String(id), kind: 'media', media,
      rms: Number.isFinite(rms) && rms > 0 ? rms : null,
      originalVolume: Number.isFinite(media.volume) ? media.volume : 1,
    });
    return () => unregister(String(id));
  }

  function unregister(id) {
    const key = String(id);
    const entry = entries.get(key);
    if (!entry) return false;
    if (active?.id === key) stop();
    pauseEntry(entry);
    entries.delete(key);
    return true;
  }

  async function play(id, { offset = 0, duration = null, playbackRate = 1 } = {}) {
    assertLive();
    const key = String(id);
    const entry = entries.get(key);
    if (!entry) throw new Error(`Unknown preview variant: ${key}`);
    stop({ notify: false });
    const playGeneration = generation;
    active = entry;
    onChange({ type: 'playing', id: key });

    if (entry.kind === 'media') {
      const level = gainFor(entry.rms ?? 0);
      entry.media.volume = clamp(entry.originalVolume * level, 0, 1);
      if (Number.isFinite(offset) && offset >= 0) {
        try { entry.media.currentTime = offset; } catch { /* metadata may not be ready */ }
      }
      if (Number.isFinite(playbackRate) && playbackRate > 0) entry.media.playbackRate = playbackRate;
      try {
        await entry.media.play();
        if (playGeneration !== generation) entry.media.pause();
      } catch (error) {
        if (playGeneration === generation) {
          active = null;
          entry.media.volume = entry.originalVolume;
          onChange({ type: 'error', id: key, error });
        }
        throw error;
      }
      return { id: key, gain: level };
    }

    const AudioContextClass = globalThis.AudioContext ?? globalThis.webkitAudioContext;
    if (!context) {
      if (!AudioContextClass) throw new Error('This browser does not provide Web Audio preview');
      context = new AudioContextClass();
    }
    if (context.state === 'suspended') await context.resume();
    if (playGeneration !== generation) return { id: key, cancelled: true };
    const source = context.createBufferSource();
    const gainNode = context.createGain();
    const level = gainFor(entry.rms, entry.peak);
    source.buffer = entry.buffer;
    source.playbackRate.value = Number.isFinite(playbackRate) && playbackRate > 0 ? playbackRate : 1;
    gainNode.gain.value = level;
    source.connect(gainNode);
    gainNode.connect(context.destination);
    source.onended = () => {
      if (entry.source !== source) return;
      entry.source = null;
      entry.gain = null;
      if (active?.id === key) {
        active = null;
        onChange({ type: 'ended', id: key });
      }
    };
    entry.source = source;
    entry.gain = gainNode;
    const start = Number.isFinite(offset) ? Math.max(0, offset) : 0;
    if (Number.isFinite(duration) && duration > 0) source.start(0, start, duration);
    else source.start(0, start);
    return { id: key, gain: level };
  }

  function dispose() {
    if (disposed) return;
    stop({ notify: false });
    for (const entry of entries.values()) pauseEntry(entry);
    entries.clear();
    disposed = true;
  }

  return Object.freeze({
    registerBuffer,
    registerMediaElement,
    unregister,
    play,
    stop,
    dispose,
    get activeId() { return active?.id ?? null; },
    get variantIds() { return [...entries.keys()]; },
  });
}
