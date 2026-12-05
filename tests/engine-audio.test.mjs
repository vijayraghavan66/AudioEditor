import test from 'node:test';
import assert from 'node:assert/strict';
import { Engine, selectSampleZone } from '../public/engine.js';

test('sample maps select pitch, velocity and articulation layers deterministically', () => {
  const zones = [
    { pitch: 60, lowPitch: 48, highPitch: 72, velocityLow: 0, velocityHigh: .55, articulation: 'soft', asset: 'soft' },
    { pitch: 60, lowPitch: 48, highPitch: 72, velocityLow: .55, velocityHigh: 1, articulation: 'soft', asset: 'loud' },
    { pitch: 67, lowPitch: 64, highPitch: 84, velocityLow: 0, velocityHigh: 1, articulation: 'staccato', asset: 'pluck' },
  ];
  const track = { sampleMap: zones };
  assert.equal(selectSampleZone(track, { pitch: 60, velocity: .3, articulation: 'soft' }).asset, 'soft');
  assert.equal(selectSampleZone(track, { pitch: 60, velocity: .8, articulation: 'soft' }).asset, 'loud');
  assert.equal(selectSampleZone(track, { pitch: 67, velocity: .8, articulation: 'staccato' }).asset, 'pluck');
  assert.equal(selectSampleZone(track, { pitch: 61, velocity: .8 }).asset, 'loud');
});

class Param {
  constructor(value = 1) { this.value = value; this.events = []; }
  cancelScheduledValues(time) { this.events.push({ type: 'cancel', time }); }
  setValueAtTime(value, time) { this.value = value; this.events.push({ type: 'set', value, time }); }
  linearRampToValueAtTime(value, time) { this.value = value; this.events.push({ type: 'ramp', value, time }); }
}

class Node {
  constructor() {
    this.gain = new Param();
    this.pan = new Param();
    this.frequency = new Param(440);
    this.playbackRate = new Param(1);
    this.connections = [];
  }
  connect(node) { this.connections.push(node); return node; }
  disconnect() { this.connections.length = 0; }
}

class FakeAudioContext {
  constructor() {
    this.sampleRate = 48000;
    this.currentTime = 0;
    this.destination = new Node();
    this.nodes = [];
    this.sources = [];
  }
  createGain() { const node = new Node(); this.nodes.push(node); return node; }
  createStereoPanner() { const node = new Node(); this.nodes.push(node); return node; }
  createOscillator() {
    const node = new Node();
    node.start = () => {};
    node.stop = () => {};
    this.nodes.push(node);
    return node;
  }
  createBufferSource() {
    const node = new Node();
    node.start = () => {};
    node.stop = () => {};
    this.nodes.push(node);
    this.sources.push(node);
    return node;
  }
  createChannelSplitter() { const node = new Node(); this.nodes.push(node); return node; }
  createAnalyser() {
    const node = new Node();
    node.fftSize = 1024;
    node.getFloatTimeDomainData = data => data.fill(0);
    this.nodes.push(node);
    return node;
  }
  async resume() {}
}

function project() {
  return {
    master: 1,
    duration: 2,
    loop: null,
    markers: [],
    buses: [{ id: 'music', gain: 1, pan: 0, mute: false }],
    tracks: [{
      id: 'lead', name: 'Lead', kind: 'midi', instrument: 'sine',
      gain: 1, pan: 0, mute: false, solo: false, bus: 'music',
      clips: [], notes: [{ id: 'note', pitch: 60, start: 0, duration: 1, velocity: 0.8 }],
      fx: [], automation: { gain: [], pan: [] },
    }],
  };
}

function installAudioContext(t) {
  const previous = globalThis.AudioContext;
  const contexts = [];
  globalThis.AudioContext = class extends FakeAudioContext {
    constructor() { super(); contexts.push(this); }
  };
  t.after(() => { globalThis.AudioContext = previous; });
  return contexts;
}

test('live fader, mute, pan, master, and bus edits use short ramps without rebuilding transport', async t => {
  const contexts = installAudioContext(t);
  const engine = new Engine();
  t.after(() => engine.stop());
  const original = project();
  await engine.load(original);
  await engine.play();
  const context = contexts[0];
  context.currentTime = 0.25;

  const next = structuredClone(original);
  next.master = 0.7;
  next.tracks[0].gain = 0.5;
  next.tracks[0].pan = -0.4;
  next.tracks[0].mute = true;
  next.buses[0].gain = 0.8;
  next.buses[0].pan = 0.3;
  next.buses[0].mute = true;
  await engine.update(next);

  const ramps = context.nodes.flatMap(node => [node.gain, node.pan])
    .flatMap(param => param.events.filter(event => event.type === 'ramp'));
  const mixerRamps = ramps.filter(event => event.time >= context.currentTime
    && event.time <= context.currentTime + 0.006 + 1e-9);
  for (const value of [0.7, 0.5, -0.4, 0, 0.8, 0.3]) {
    assert.ok(mixerRamps.some(event => event.value === value), `expected a click-free ramp to ${value}`);
  }
  assert.ok(mixerRamps.every(event => Math.abs(event.time - (context.currentTime + 0.006)) < 1e-9));
  assert.equal(engine.playing, true);
  engine.stop();
});

test('MIDI note sources ramp at each scheduled segment edge', async t => {
  const contexts = installAudioContext(t);
  const engine = new Engine();
  t.after(() => engine.stop());
  await engine.load(project());
  await engine.play();
  const amp = contexts[0].nodes.findLast(node => node.gain.events.some(event => event.type === 'set'));
  assert.ok(amp, 'a per-note envelope should be scheduled');
  const ramps = amp.gain.events.filter(event => event.type === 'ramp');
  assert.deepEqual(ramps.map(event => [event.value, event.time]), [[0.8, 0.005], [0.8, 0.995], [0, 1]]);
  engine.stop();
});

test('a repaired asset cannot be overwritten by an older in-flight decode', async t => {
  const contexts = installAudioContext(t);
  const pending = [];
  let invalidations = 0;
  const engine = new Engine({
    decodeAsset: () => new Promise(resolve => pending.push(resolve)),
    invalidateAsset: () => { invalidations++; },
  });
  t.after(() => engine.stop());
  const cue = project();
  cue.tracks[0].instrument = 'sample';
  cue.tracks[0].sampleMap = [{ asset: 'repairable', pitch: 60 }];
  await engine.load(cue);

  const stalePlay = engine.play();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 1);
  engine.forgetAsset('repairable');
  engine.stop();
  const repairedPlay = engine.play();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(pending.length, 2);
  assert.equal(invalidations, 1);

  const staleBuffer = { numberOfChannels: 1, length: 16, duration: 1, label: 'stale' };
  const repairedBuffer = { numberOfChannels: 1, length: 16, duration: 1, label: 'repaired' };
  pending[1](repairedBuffer);
  await repairedPlay;
  pending[0](staleBuffer);
  await new Promise(resolve => setImmediate(resolve));
  engine.seek(0);
  await stalePlay;
  assert.equal(engine.playing, true);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].sources.at(-1).buffer, repairedBuffer);
});
