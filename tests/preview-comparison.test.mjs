import test from 'node:test';
import assert from 'node:assert/strict';
import { audioBufferRms, createPreviewComparison } from '../public/preview-comparison.js';

function buffer(...channels) {
  return {
    numberOfChannels: channels.length,
    getChannelData(index) { return Float32Array.from(channels[index]); },
  };
}

class FakeSource {
  playbackRate = { value: 1 };
  connect(node) { this.destination = node; }
  disconnect() { this.disconnected = true; }
  start(...args) { this.started = args; }
  stop() { this.stopped = true; }
}

class FakeContext {
  state = 'running';
  destination = {};
  sources = [];
  createBufferSource() { const source = new FakeSource(); this.sources.push(source); return source; }
  createGain() { return { gain: { value: 1 }, connect() {} }; }
}

function media() {
  return {
    volume: 0.8, currentTime: 0, playbackRate: 1, paused: true,
    pause() { this.paused = true; },
    async play() { this.paused = false; },
  };
}

test('computes RMS across channels and handles silence', () => {
  assert.equal(audioBufferRms(buffer([1, -1], [1, -1])), 1);
  assert.equal(audioBufferRms(buffer([0, 0])), 0);
});

test('exclusive buffer audition level matches variants and stops the prior source', async () => {
  const ctx = new FakeContext();
  const events = [];
  const audition = createPreviewComparison({ audioContext: ctx, onChange: event => events.push(event) });
  audition.registerBuffer('loud-midi', buffer([0.8, -0.8]));
  audition.registerBuffer('quiet-render', buffer([0.2, -0.2]));

  const first = await audition.play('loud-midi', { offset: 1.25, duration: 4 });
  const firstSource = ctx.sources[0];
  assert.ok(first.gain < 1);
  assert.deepEqual(firstSource.started, [0, 1.25, 4]);
  assert.equal(audition.activeId, 'loud-midi');
  const registered = audition.variantIds;
  assert.deepEqual(registered, ['loud-midi', 'quiet-render']);

  await audition.play('quiet-render');
  assert.equal(audition.activeId, 'quiet-render');
  // The earlier source is stopped before the next source takes ownership.
  assert.equal(firstSource.stopped, true);
  assert.ok(ctx.sources[1].destination.gain.value > 1, 'quiet alternative is raised toward the shared reference level');
  assert.deepEqual(events.map(event => event.type), ['playing', 'playing']);
  audition.stop();
  assert.equal(audition.activeId, null);
  audition.dispose();
});

test('exclusive rendered-media audition restores volume on switch and stop', async () => {
  const a = media();
  const b = media();
  const audition = createPreviewComparison({ targetRms: 0.2 });
  audition.registerMediaElement('A', a, { rms: 0.2 });
  audition.registerMediaElement('B', b, { rms: 0.4 });

  await audition.play('A', { offset: 3, playbackRate: 1.1 });
  assert.equal(a.paused, false);
  assert.equal(a.currentTime, 3);
  assert.equal(a.playbackRate, 1.1);
  assert.equal(a.volume, 0.8);

  await audition.play('B');
  assert.equal(a.paused, true);
  assert.equal(a.volume, 0.8);
  assert.equal(b.paused, false);
  assert.equal(b.volume, 0.4);
  audition.stop();
  assert.equal(b.paused, true);
  assert.equal(b.volume, 0.8);
  audition.dispose();
});

test('unknown variant, invalid buffer and disposed instance fail clearly', async () => {
  const audition = createPreviewComparison({ audioContext: new FakeContext() });
  assert.throws(() => audition.registerBuffer('bad', null), /AudioBuffer/);
  await assert.rejects(audition.play('missing'), /Unknown preview variant/);
  audition.dispose();
  assert.throws(() => audition.registerMediaElement('later', media()), /disposed/);
});
