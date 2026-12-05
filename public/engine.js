import {decodeAudioAsset, invalidateAudioAsset} from './audio-cache.js';

const LOOKAHEAD = 0.15;
const TICK_MS = 25;
const MIX_RAMP_SECONDS = 0.006;
const OSCILLATORS = ['sine', 'triangle', 'square', 'sawtooth'];

const number = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const level = (value, fallback = 1) => Math.max(0, number(value, fallback));

function setParam(param, value, context, smooth = false) {
  if (!smooth || !context || !Number.isFinite(context.currentTime)
    || typeof param.cancelScheduledValues !== 'function'
    || typeof param.setValueAtTime !== 'function'
    || typeof param.linearRampToValueAtTime !== 'function') {
    param.value = value;
    return;
  }
  const now = context.currentTime;
  const current = number(param.value, value);
  if (Math.abs(current - value) < 1e-5) return;
  param.cancelScheduledValues(now);
  param.setValueAtTime(current, now);
  param.linearRampToValueAtTime(value, now + MIX_RAMP_SECONDS);
}

function extent(project) {
  let end = Math.max(0, number(project.duration), number(project.video?.start));
  for (const marker of project.markers ?? []) end = Math.max(end, number(marker.time));
  for (const track of project.tracks) {
    for (const item of [...(track.clips ?? []), ...(track.notes ?? [])]) {
      end = Math.max(end, number(item.start) + level(item.duration, 0));
    }
  }
  if (project.loop && project.loop.end > Math.max(0, number(project.loop.start))) {
    end = Math.max(end, number(project.loop.end));
  }
  return end;
}

function loopRange(project, sampleRate) {
  if (!project.loop) return null;
  const start = Math.max(0, number(project.loop.start));
  const end = number(project.loop.end);
  return end - start >= 1 / sampleRate ? { start, end } : null;
}

function mixTracks(project, graph, context, smooth = false) {
  const soloed = project.tracks.some(track => track.solo);
  setParam(graph.master.gain, level(project.master), context, smooth);
  project.tracks.forEach((track, index) => {
    const nodes = graph.tracks[index];
    if (!nodes) return;
    const { gain, pan, gate, automation } = nodes;
    setParam(gate.gain, track.mute || (soloed && !track.solo) ? 0 : 1, context, smooth);
    if (!automation.gain.length) setParam(gain.gain, level(track.gain), context, smooth);
    if (!automation.pan.length) setParam(pan.pan, clamp(number(track.pan), -1, 1), context, smooth);
  });
  for (const [id, nodes] of graph.buses ?? []) {
    const bus = project.buses?.find(item => item.id === id);
    setParam(nodes.gain.gain, level(bus?.gain), context, smooth);
    setParam(nodes.gate.gain, bus?.mute ? 0 : 1, context, smooth);
    setParam(nodes.pan.pan, clamp(number(bus?.pan), -1, 1), context, smooth);
  }
}

function biquad(context, type, frequency, q = 0.707, gain = 0) {
  const filter = context.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = clamp(frequency, 0, context.sampleRate / 2);
  filter.Q.value = q;
  filter.gain.value = gain;
  return filter;
}

function effectList(fx) {
  if (Array.isArray(fx)) return fx.filter(Boolean);
  if (!fx || typeof fx !== 'object') return [];
  if (fx.type) return [fx];
  return Object.entries(fx).filter(([, settings]) => settings || settings === 0)
    .map(([type, settings]) => typeof settings === 'object'
      ? { type, ...settings }
      : { type, ...(typeof settings === 'number' && { value: settings }) });
}

function impulse(context, seconds, decay) {
  const length = Math.max(1, Math.ceil(seconds * context.sampleRate));
  const buffer = context.createBuffer(2, length, context.sampleRate);
  let seed = 17;
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let frame = 0; frame < length; frame++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      data[frame] = (seed / 2147483648 - 1) * (1 - frame / length) ** decay;
    }
  }
  return buffer;
}

function applyEffects(context, input, fx) {
  for (const effect of effectList(fx)) {
    if (effect.enabled === false || effect.bypass) continue;
    let node;
    switch (effect.type) {
      case 'eq':
        for (const [band, type, frequency] of [
          ['low', 'lowshelf', 200], ['mid', 'peaking', 1000], ['high', 'highshelf', 4000],
        ]) {
          const gain = number(effect[band]);
          if (!gain) continue;
          const filter = biquad(context, type, number(effect[`${band}Frequency`], frequency), number(effect.Q,1), gain);
          input.connect(filter);
          input = filter;
        }
        continue;
      case 'filter':
      case 'lowpass':
      case 'highpass':
      case 'bandpass':
      case 'notch':
      case 'peaking':
      case 'lowshelf':
      case 'highshelf': {
        const mode = effect.type === 'filter' ? effect.mode ?? 'lowpass' : effect.type;
        if (!['lowpass', 'highpass', 'bandpass', 'notch', 'peaking', 'lowshelf', 'highshelf'].includes(mode)) continue;
        node = biquad(context, mode, number(effect.frequency ?? effect.cutoff ?? effect.value, 1000),
          number(effect.q ?? effect.Q, 0.707), number(effect.gain));
        break;
      }
      case 'width': {
        const amount=clamp(number(effect.width,1),0,2);
        const split=context.createChannelSplitter(2), merge=context.createChannelMerger(2);
        const stereo=context.createGain();stereo.channelCount=2;stereo.channelCountMode='explicit';
        input.connect(stereo).connect(split);
        for(let from=0;from<2;from++)for(let to=0;to<2;to++){
          const weight=context.createGain();weight.gain.value=(1+(from===to?amount:-amount))/2;
          split.connect(weight,from).connect(merge,0,to);
        }
        input=merge;continue;
      }
      case 'saturation': {
        const drive=clamp(number(effect.drive,2),1,30),mix=clamp(number(effect.mix,.4),0,1);
        const shaper=context.createWaveShaper(),output=context.createGain(),dry=context.createGain(),wet=context.createGain();
        shaper.curve=Float32Array.from({length:2049},(_,i)=>Math.tanh((i/1024-1)*drive)/Math.tanh(drive));
        shaper.oversample='2x';dry.gain.value=1-mix;wet.gain.value=mix;
        input.connect(dry).connect(output);input.connect(shaper).connect(wet).connect(output);input=output;continue;
      }
      case 'limiter': {
        const ceiling=10**(clamp(number(effect.threshold,-1),-60,0)/20);
        node=context.createWaveShaper();node.curve=Float32Array.from({length:2049},(_,i)=>clamp(i/1024-1,-ceiling,ceiling));
        break;
      }
      case 'compressor':
        node = context.createDynamicsCompressor();
        for (const param of ['threshold', 'knee', 'ratio', 'attack', 'release']) {
          if (Number.isFinite(effect[param])) {
            node[param].value = clamp(effect[param], node[param].minValue, node[param].maxValue);
          }
        }
        break;
      case 'gain':
        node = context.createGain();
        node.gain.value = level(effect.gain ?? effect.value);
        break;
      case 'delay':
      case 'reverb': {
        const mix = clamp(number(effect.mix ?? effect.wet ?? (effect.type === 'reverb' ? effect.value : undefined), 0.25), 0, 1);
        if (mix === 0) continue;
        const dry = context.createGain();
        const wet = context.createGain();
        const output = context.createGain();
        dry.gain.value = 1 - mix;
        wet.gain.value = mix;
        if (effect.type === 'delay') {
          node = context.createDelay(5);
          node.delayTime.value = clamp(number(effect.time ?? effect.delayTime ?? effect.value, 0.25), 0, 5);
          const feedback = context.createGain();
          feedback.gain.value = clamp(number(effect.feedback, 0.3), 0, 0.95);
          node.connect(feedback).connect(node);
        } else {
          node = context.createConvolver();
          node.buffer = impulse(context, clamp(number(effect.seconds ?? effect.time, 1.5), 0.01, 8),
            clamp(number(effect.decay, 2), 0.1, 10));
        }
        input.connect(dry).connect(output);
        input.connect(node).connect(wet).connect(output);
        input = output;
        continue;
      }
      default:
        continue;
    }
    input.connect(node);
    input = node;
  }
  return input;
}

const hasEffects = fx => effectList(fx).some(effect => effect.enabled !== false && !effect.bypass);

function automationPoints(points, normalize) {
  const byTime = new Map();
  for (const point of Array.isArray(points) ? points : []) {
    if (Number.isFinite(point?.time) && point.time >= 0 && Number.isFinite(point.value)) {
      byTime.set(point.time, normalize(point.value));
    }
  }
  return [...byTime].sort(([a], [b]) => a - b);
}

function interpolate([start, a], [end, b], time) {
  return a + (b - a) * ((time - start) / (end - start));
}

function scheduleAutomation(param, points, base, from, to, when) {
  if (!points.length) return;
  // Use the static fader until the first keyframe, then interpolate between points.
  let index = points.findIndex(([time]) => time > from);
  if (index === -1) index = points.length;
  let previous = points[index - 1];
  const next = points[index];
  const initial = previous ? (next ? interpolate(previous, next, from) : previous[1]) : base;
  param.setValueAtTime(initial, when);
  for (; index < points.length; index++) {
    const point = points[index];
    if (point[0] >= to) {
      if (previous) param.linearRampToValueAtTime(interpolate(previous, point, to), when + (to - from));
      break;
    }
    const at = when + (point[0] - from);
    if (previous) param.linearRampToValueAtTime(point[1], at);
    else param.setValueAtTime(point[1], at);
    previous = point;
  }
}

function meterChannels(context, input) {
  const splitter = context.createChannelSplitter(2);
  input.connect(splitter);
  return [0, 1].map(channel => {
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    splitter.connect(analyser, channel);
    return analyser;
  });
}

function readMeter(analysers, samples) {
  let peak = 0;
  let squares = 0;
  for (const analyser of analysers) {
    analyser.getFloatTimeDomainData(samples);
    for (const sample of samples) {
      peak = Math.max(peak, Math.abs(sample));
      squares += sample * sample;
    }
  }
  return { peak, rms: Math.sqrt(squares / (samples.length * analysers.length)) };
}

function duckingPlan(project, selected) {
  const byId = new Map(project.tracks.map((track, index) => [track.id, index]));
  const keys = project.tracks.map((track, index) => {
    if (selected && !selected.has(track.id)) return null;
    const source = byId.get(track.duck?.source);
    const amount = clamp(number(track.duck?.amount), 0, 1);
    return amount && source !== undefined && source !== index ? { source, amount } : null;
  });
  return { keys, sources: new Set(keys.filter(Boolean).map(key => key.source)) };
}

function duckDetector(context, source) {
  // Rectify before downmixing so opposite-polarity channels still trigger ducking.
  const rectify = context.createWaveShaper();
  rectify.curve = new Float32Array([1, 0, 1]);
  const envelope = biquad(context, 'lowpass', 10);
  envelope.channelCount = 1;
  envelope.channelCountMode = 'explicit';
  const activity = context.createWaveShaper();
  activity.curve = Float32Array.from({ length: 9 }, (_, index) => clamp(index - 4, 0, 1));
  source.connect(rectify).connect(envelope).connect(activity);
  return activity;
}

function makeGraph(context, project, destination, { selected, ducking, meters = false }) {
  const master = context.createGain();
  master.channelCount = 2;
  master.channelCountMode = 'explicit';
  master.connect(destination);
  const buses = new Map();
  // A bus ID shares one input and FX chain. Unconfigured IDs create unity groups.
  const busSettings = new Map((project.buses ?? []).map(bus => [bus.id, bus]));
  function destinationFor(id) {
    if (id == null || id === '') return master;
    if (!buses.has(id)) {
      const settings = busSettings.get(id);
      const input = context.createGain();
      input.channelCount = 2;
      input.channelCountMode = 'explicit';
      const gain = context.createGain();
      gain.gain.value = level(settings?.gain);
      const gate = context.createGain();
      gate.gain.value = settings?.mute ? 0 : 1;
      const pan = context.createStereoPanner();
      pan.pan.value = clamp(number(settings?.pan), -1, 1);
      applyEffects(context, input, settings?.fx).connect(gain).connect(gate).connect(pan).connect(master);
      buses.set(id, { input, gain, gate, pan });
    }
    return buses.get(id).input;
  }

  const tracks = project.tracks.map((track, index) => {
    if (selected && !selected.has(track.id) && !ducking.sources.has(index)) return null;
    const input = context.createGain();
    const gain = context.createGain();
    const pan = context.createStereoPanner();
    const gate = context.createGain();
    const automation = {
      gain: automationPoints(track.automation?.gain, value => level(value)),
      pan: automationPoints(track.automation?.pan, value => clamp(value, -1, 1)),
    };
    applyEffects(context, input, track.fx).connect(gain).connect(pan).connect(gate);
    return { input, gain, pan, gate, automation };
  });
  const detectors = new Map();
  project.tracks.forEach((track, index) => {
    if (selected && !selected.has(track.id)) return;
    const nodes = tracks[index];
    let output = nodes.gate;
    const key = ducking.keys[index];
    if (key) {
      // Tap before ducking so mutual keys cannot create a feedback cycle.
      if (!detectors.has(key.source)) {
        detectors.set(key.source, duckDetector(context, tracks[key.source].gate));
      }
      const modulation = context.createGain();
      modulation.gain.value = -key.amount;
      const duck = context.createGain();
      detectors.get(key.source).connect(modulation).connect(duck.gain);
      output = output.connect(duck);
    }
    if (meters) nodes.meters = meterChannels(context, output);
    output.connect(destinationFor(track.bus));
  });
  const graph = { master, tracks, buses };
  mixTracks(project, graph, context);
  return graph;
}

// Evaluate fades at the actual playback offset, including seeks and cropped exports.
function envelope(param, when, from, to, duration, gain, fadeIn, fadeOut, edgeFadeIn = 0, edgeFadeOut = 0) {
  const value = time => gain * Math.min(
    fadeIn ? clamp(time / fadeIn, 0, 1) : 1,
    fadeOut ? clamp((duration - time) / fadeOut, 0, 1) : 1,
    edgeFadeIn ? clamp((time - from) / edgeFadeIn, 0, 1) : 1,
    edgeFadeOut ? clamp((to - time) / edgeFadeOut, 0, 1) : 1,
  );
  param.setValueAtTime(value(from), when);
  const points = [fadeIn, duration - fadeOut, to];
  if (edgeFadeIn) points.push(from + edgeFadeIn);
  if (edgeFadeOut) points.push(to - edgeFadeOut);
  if (fadeIn && fadeOut && fadeIn + fadeOut > duration) {
    points.push(duration * fadeIn / (fadeIn + fadeOut));
  }
  for (const time of [...new Set(points)].sort((a, b) => a - b)) {
    if (time > from && time <= to) param.linearRampToValueAtTime(value(time), when + (time - from));
  }
}

export function selectSampleZone(track, note) {
  const zones = track.sampleMap ?? [];
  const pitchZones = zones.filter(zone => note.pitch >= (zone.lowPitch ?? 0) && note.pitch <= (zone.highPitch ?? 127));
  const inRange = pitchZones.length ? pitchZones : zones;
  const velocityZones = inRange.filter(zone => (note.velocity ?? .72) >= (zone.velocityLow ?? 0) && (note.velocity ?? .72) <= (zone.velocityHigh ?? 1));
  const usable = velocityZones.length ? velocityZones : inRange;
  return usable.reduce((best, zone) => {
    if (!best) return zone;
    const articulation = note.articulation ? Number(zone.articulation === note.articulation) : 0;
    const bestArticulation = note.articulation ? Number(best.articulation === note.articulation) : 0;
    return articulation > bestArticulation || (articulation === bestArticulation && Math.abs(zone.pitch-note.pitch) < Math.abs(best.pitch-note.pitch)) ? zone : best;
  }, null);
}

const sampleZone = selectSampleZone;

function scheduleRange(context, project, graph, buffers, from, to, when, active) {
  project.tracks.forEach((track, index) => {
    const nodes = graph.tracks[index];
    if (!nodes) return;
    const { input, gain, pan, automation } = nodes;
    scheduleAutomation(gain.gain, automation.gain, level(track.gain), from, to, when);
    scheduleAutomation(pan.pan, automation.pan, clamp(number(track.pan), -1, 1), from, to, when);
    const midi = track.kind === 'midi';
    for (const item of (midi ? track.notes : track.clips) ?? []) {
      const start = number(item.start);
      const duration = level(item.duration, 0);
      const sampled = midi && track.instrument === 'sample';
      const zone = sampled ? sampleZone(track, item) : undefined;
      const oscillator = midi && !sampled;
      const buffer = oscillator ? null : buffers.get(sampled ? zone?.asset : item.asset);
      if (!oscillator && !buffer) continue;
      const rate = zone ? 2 ** ((item.pitch - zone.pitch) / 12) : 1;
      const offset = midi ? 0 : level(item.offset, 0);
      const first = Math.max(from, start);
      const last = Math.min(to, start + duration, oscillator ? Infinity : start + (buffer.duration - offset) / rate);
      if (last <= first) continue;
      const edgeRamp = Math.min(0.005, (last - first) / 2);
      const clippedAtStart = first > start + 1e-9;
      const clippedBeforeClipEnd = last < start + duration - 1e-9;
      const loopBoundary = project.loop && Math.abs(to - project.loop.end) < 1e-9;
      const clippedAtEnd = clippedBeforeClipEnd && (last < to - 1e-9 || loopBoundary);
      const segmentEdgeFadeIn = clippedAtStart ? edgeRamp : 0;
      const segmentEdgeFadeOut = clippedAtEnd ? edgeRamp : 0;

      const at = when + (first - from);
      const amp = context.createGain();
      let source;
      if (oscillator) {
        source = context.createOscillator();
        source.type = OSCILLATORS.includes(track.instrument) ? track.instrument : 'sine';
        source.frequency.value = 440 * 2 ** ((clamp(number(item.pitch, 69), 0, 127) - 69) / 12);
        const ramp = Math.min(0.005, duration / 2);
        envelope(amp.gain, at, first - start, last - start, duration,
          clamp(number(item.velocity, 1), 0, 1), ramp, ramp, segmentEdgeFadeIn, segmentEdgeFadeOut);
      } else {
        source = context.createBufferSource();
        source.buffer = buffer;
        source.playbackRate.value = rate;
        const ramp = Math.min(.005, duration / 2);
        envelope(amp.gain, at, first - start, last - start, duration,
          sampled ? clamp(number(item.velocity), 0, 1) : level(item.gain),
          sampled ? ramp : Math.max(ramp, clamp(number(item.fadeIn), 0, duration)),
          sampled ? ramp : Math.max(ramp, clamp(number(item.fadeOut), 0, duration)),
          segmentEdgeFadeIn, segmentEdgeFadeOut);
      }
      source.connect(amp).connect(input);
      if (active) {
        active.add(source);
        source.onended = () => {
          active.delete(source);
          source.disconnect();
          amp.disconnect();
        };
      }
      if (oscillator) {
        source.start(at);
        source.stop(at + (last - first));
      } else {
        source.start(at, offset + (first - start) * rate, (last - first) * rate);
      }
    }
  });
}

function assetIds(project, start = -Infinity, end = Infinity, selected, sources) {
  const ids = new Set();
  project.tracks.forEach((track, index) => {
    if (selected && !selected.has(track.id) && !sources?.has(index)) return;
    if (track.kind === 'midi') {
      if (track.instrument === 'sample') for (const note of track.notes ?? []) {
        if (note.start >= end || note.start + note.duration <= start) continue;
        const zone = sampleZone(track, note);
        if (zone) ids.add(zone.asset);
      }
      return;
    }
    for (const clip of track.clips ?? []) {
      if (clip.asset && clip.start < end && clip.start + clip.duration > start) ids.add(clip.asset);
    }
  });
  return ids;
}

function scheduleKey(project) {
  return JSON.stringify([
    extent(project), project.loop,
    (project.buses ?? []).map(bus => [bus.id, bus.fx]),
    project.tracks.map(track => [
      track.id, track.kind, track.instrument, track.sampleMap, track.clips, track.notes, track.fx, track.bus,
      track.automation, track.duck,
      track.automation?.gain?.length ? track.gain : null,
      track.automation?.pan?.length ? track.pan : null,
    ]),
  ]);
}

export class Engine {
  #project = { tracks: [], duration: 0, loop: null };
  #key = scheduleKey(this.#project);
  #decodeAsset;
  #invalidateAsset;
  #audio;
  #samples = new Float32Array(1024);
  #buffers = new Map();
  #bufferBytes = 0;
  #pending = new Map();
  #assetGenerations = new Map();
  #position = 0;
  #run = null;
  #playRequest = null;

  /**
   * Supply an alternate validated local-library decoder without teaching the
   * transport about filesystem paths or catalogue storage.
   * @param {{decodeAsset?: (id:string, context:BaseAudioContext)=>Promise<AudioBuffer>, invalidateAsset?: (id:string)=>void}} [adapter]
   */
  constructor({ decodeAsset = decodeAudioAsset, invalidateAsset = invalidateAudioAsset } = {}) {
    if (typeof decodeAsset !== 'function' || typeof invalidateAsset !== 'function') {
      throw new TypeError('Audio asset adapter requires decodeAsset and invalidateAsset functions.');
    }
    this.#decodeAsset = decodeAsset;
    this.#invalidateAsset = invalidateAsset;
  }

  #context() {
    if (!this.#audio) {
      const Context = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      this.#audio = new Context();
    }
    return this.#audio;
  }

  #decode(id, context, buffers = this.#buffers, jobs = this.#pending) {
    if (buffers.has(id)) return Promise.resolve(buffers.get(id));
    if (jobs.has(id)) return jobs.get(id);
    const generation = this.#assetGenerations.get(id) ?? 0;
    let pending;
    pending = this.#decodeAsset(id, context)
      .then(buffer => {
        if ((this.#assetGenerations.get(id) ?? 0) !== generation) {
          if (jobs.get(id) === pending) jobs.delete(id);
          return this.#decode(id, context, buffers, jobs);
        }
        if (buffers === this.#buffers) {
          const bytes = buffer.numberOfChannels * buffer.length * 4;
          while (this.#bufferBytes + bytes > 512 * 1024 * 1024 && buffers.size) {
            this.forgetAsset(buffers.keys().next().value, false);
          }
          if (bytes > 512 * 1024 * 1024) return buffer;
          this.#bufferBytes += bytes;
        }
        buffers.set(id, buffer);
        return buffer;
      })
      .finally(() => { if (jobs.get(id) === pending) jobs.delete(id); });
    jobs.set(id, pending);
    return pending;
  }

  #prepare(project) {
    const needed = [...assetIds(project)], missing = needed.filter(id => !this.#buffers.has(id));
    const already = needed.filter(id => this.#buffers.has(id));
    if (!missing.length) return Promise.resolve(false);
    const context = this.#context();
    return Promise.allSettled(missing.map(id => this.#decode(id, context)))
      .then(results => {
        const loaded = already.concat(missing.filter((_,i)=>results[i].status==='fulfilled'));
        if (loaded.some(id=>!this.#buffers.has(id))) throw Error('This session exceeds the 512 MiB live decoded-audio budget. Shorten or consolidate long source recordings.');
        return loaded.length>already.length;
      });
  }

  /** Drop a cached decode after the original file is repaired on disk. */
  forgetAsset(id, invalidate = true) {
    const old=this.#buffers.get(id);
    if(old) this.#bufferBytes-=old.numberOfChannels*old.length*4;
    this.#buffers.delete(id);
    if(invalidate) {
      this.#assetGenerations.set(id,(this.#assetGenerations.get(id)??0)+1);
      this.#pending.delete(id);
      this.#invalidateAsset(id);
    }
  }

  /** Replace the project and reset the transport without decoding its assets. */
  async load(project) {
    this.stop();
    this.#project = structuredClone(project);
    this.#key = scheduleKey(this.#project);
  }

  /** Resume playback from the current timeline position. */
  async play() {
    if (this.playing) return;
    if (this.#playRequest) return this.#playRequest.promise;

    const context = this.#context();
    const request = {};
    this.#playRequest = request;
    request.promise = (async () => {
      try {
        await context.resume();
        let project;
        do {
          if (this.#playRequest !== request) return;
          project = this.#project;
          await this.#prepare(project);
        } while (project !== this.#project);
        if (this.#playRequest !== request) return;
        const end = extent(project);
        if (end <= 0) return;
        const atEnd = this.#position >= end;
        this.#start(atEnd && !loopRange(project, context.sampleRate) ? 0 : this.#position);
      } finally {
        if (this.#playRequest === request) this.#playRequest = null;
      }
    })();
    return request.promise;
  }

  pause() {
    this.#playRequest = null;
    this.#position = this.time;
    this.#clearRun({ fade: MIX_RAMP_SECONDS });
  }

  stop() {
    this.pause();
    this.#position = 0;
  }

  /** Set the playhead in seconds. */
  seek(t) {
    const wasPlaying = this.playing;
    this.#position = clamp(number(t), 0, extent(this.#project));
    if (wasPlaying) this.#start(this.#position);
  }

  /** Apply edits at the current playhead and preload newly referenced audio. */
  update(project) {
    const position = this.time;
    const snapshot = structuredClone(project);
    const key = scheduleKey(snapshot);
    const previousKey = this.#key;
    this.#project = snapshot;
    this.#key = key;
    this.#position = clamp(position, 0, extent(snapshot));
    const wasRunning = !!this.#run;
    if (this.#run) {
      if (key === previousKey) mixTracks(snapshot, this.#run.graph, this.#audio, true);
      else this.#clearRun({ fade: MIX_RAMP_SECONDS });
    }
    return wasRunning ? this.#prepare(snapshot).then(loaded => {
      if (this.#project === snapshot && (loaded || key !== previousKey)) this.#start(this.#position);
    }) : Promise.resolve();
  }

  #start(position) {
    this.#clearRun({ fade: MIX_RAMP_SECONDS });
    const context = this.#context();
    const end = extent(this.#project);
    const loop = loopRange(this.#project, context.sampleRate);
    const start = loop && position >= loop.end ? loop.start : position;
    this.#position = start;
    if (start >= end) return;

    const graph = makeGraph(context, this.#project, context.destination, {
      ducking: duckingPlan(this.#project),
      meters: true,
    });
    const meters = meterChannels(context, graph.master);
    const at = context.currentTime;
    const edge = loop?.end ?? end;
    const run = { start, at, edge, loop, graph, meters, next: at + (edge - start), sources: new Set() };
    this.#run = run;
    scheduleRange(context, this.#project, graph, this.#buffers, start, edge, at, run.sources);
    this.#tick(run);
    if (this.#run === run) run.timer = setInterval(() => this.#tick(run), TICK_MS);
  }

  #clearRun({ fade = 0 } = {}) {
    const run = this.#run;
    if (!run) return;
    this.#run = null;
    clearInterval(run.timer);
    if (fade > 0 && this.#audio?.state !== 'closed' && Number.isFinite(this.#audio?.currentTime)) {
      const now = this.#audio.currentTime;
      const releaseAt = now + fade;
      const gain = run.graph.master.gain;
      gain.cancelScheduledValues(now);
      gain.setValueAtTime(number(gain.value), now);
      gain.linearRampToValueAtTime(0, releaseAt);
      for (const source of run.sources) {
        try { source.stop(releaseAt); } catch { /* The source may already have ended. */ }
      }
      // Let the short master release reach the output before disconnecting the graph.
      setTimeout(() => run.graph.master.disconnect(), Math.ceil(fade * 1000) + 5);
      return;
    }
    run.graph.master.disconnect();
    for (const source of run.sources) {
      try { source.stop(); } catch { /* The source may already have ended. */ }
      source.disconnect();
    }
    run.sources.clear();
  }

  #finish(run) {
    this.#position = run.edge;
    this.#clearRun();
  }

  #tick(run) {
    if (this.#run !== run) return;
    const now = this.#audio.currentTime;
    if (!run.loop) {
      if (now >= run.next) this.#finish(run);
      return;
    }
    const length = run.loop.end - run.loop.start;
    // If the JS thread was stalled, resume at the audio clock's current phase.
    if (run.next <= now) {
      const elapsed = now - run.next;
      const phase = elapsed % length;
      scheduleRange(this.#audio, this.#project, run.graph, this.#buffers,
        run.loop.start + phase, run.edge, now, run.sources);
      run.next = now + (length - phase);
    }
    while (run.next < now + LOOKAHEAD) {
      scheduleRange(this.#audio, this.#project, run.graph, this.#buffers,
        run.loop.start, run.edge, run.next, run.sources);
      run.next += length;
    }
  }

  get time() {
    const run = this.#run;
    if (!run) return this.#position;
    const elapsed = Math.max(0, this.#audio.currentTime - run.at);
    const firstPass = run.edge - run.start;
    if (elapsed < firstPass) return run.start + elapsed;
    if (run.loop) return run.loop.start + (elapsed - firstPass) % (run.edge - run.loop.start);
    this.#finish(run);
    return this.#position;
  }

  get playing() {
    void this.time;
    return this.#run !== null;
  }

  get meter() {
    if (!this.playing) return { peak: 0, rms: 0 };
    return readMeter(this.#run.meters, this.#samples);
  }

  /** Peak and RMS by track ID, measured after fader, pan, and ducking, before the bus. */
  get trackMeters() {
    const run = this.playing ? this.#run : null;
    return Object.fromEntries(this.#project.tracks.map((track, index) => [
      track.id, run ? readMeter(run.graph.tracks[index].meters, this.#samples) : { peak: 0, rms: 0 },
    ]));
  }

  /**
   * Render the requested timeline range into a stereo AudioBuffer.
   * @param {number} start Timeline start in seconds.
   * @param {number} end Timeline end in seconds.
   * @param {{stems?: string[]}} [options] Track IDs to include in the stereo mix.
   * @returns {Promise<AudioBuffer>}
   */
  async render(start, end, { stems, project = this.#project } = {}) {
    const from = number(start, NaN);
    const to = number(end, NaN);
    if (!(from >= 0 && to > from)) throw new RangeError('Expected 0 <= start < end');
    const OfflineContext = globalThis.OfflineAudioContext ?? globalThis.webkitOfflineAudioContext;
    const rate = 48000;
    const frames = Math.ceil((to - from) * rate);
    const maxFrames = rate * 600;
    if (frames > maxFrames) throw new RangeError('Offline export is limited to 10 minutes. Export a shorter loop region.');
    const selected = stems ? new Set(stems) : undefined;
    const ducking = duckingPlan(project, selected);
    const routedBuses = new Set(project.tracks
      .filter(track => !selected || selected.has(track.id)).map(track => track.bus));
    // Warm up track effects, group effects, and sidechain envelopes before cropping.
    const needsPreroll = ducking.sources.size > 0 || project.tracks.some((track, index) =>
      (!selected || selected.has(track.id) || ducking.sources.has(index)) && hasEffects(track.fx))
      || (project.buses ?? []).some(bus => routedBuses.has(bus.id) && hasEffects(bus.fx));
    const preroll = needsPreroll ? Math.floor(from * rate) : 0;
    if (preroll + frames > maxFrames) throw new RangeError('This region needs more than 10 minutes of effect history to render.');
    const renderFrom = from - preroll / rate;
    const context = new OfflineContext(2, preroll + frames, rate);
    // decodeAudioData resamples to the decoding context. Do not reuse a
    // device-rate decode for offline delivery at a different sample rate.
    const decoded = new Map();
    const pending = new Map();
    const useLiveCache = this.#audio?.sampleRate === rate;
    await Promise.all([...assetIds(project, renderFrom, to, selected, ducking.sources)].map(async id => {
      const buffer = useLiveCache ? await this.#decode(id, context) : await this.#decode(id, context, decoded, pending);
      decoded.set(id, buffer);
    }));
    const graph = makeGraph(context, project, context.destination, { selected, ducking });
    scheduleRange(context, project, graph, decoded, renderFrom, to, 0);
    const rendered = await context.startRendering();
    if (!preroll) return rendered;
    const result = context.createBuffer(2, frames, rate);
    for (let channel = 0; channel < result.numberOfChannels; channel++) {
      result.copyToChannel(rendered.getChannelData(channel).subarray(preroll), channel);
    }
    return result;
  }
}
