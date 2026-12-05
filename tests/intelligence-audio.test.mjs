import test from 'node:test';
import assert from 'node:assert/strict';
import { extractAudioFeatures, audioFeatureVector } from '../scripts/intelligence/audio-features.mjs';

function toneWav(frequency, { seconds = 0.08, amplitude = 0.5, rate = 8000, channels = 1 } = {}) {
  const frames = Math.round(seconds * rate), dataSize = frames * channels * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(buffer.length - 8, 4); buffer.write('WAVE', 8);
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22); buffer.writeUInt32LE(rate, 24); buffer.writeUInt32LE(rate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32); buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36); buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < frames; i++) for (let channel = 0; channel < channels; channel++) {
    const value = Math.round(32767 * amplitude * Math.sin(2 * Math.PI * frequency * i / rate));
    buffer.writeInt16LE(value, 44 + (i * channels + channel) * 2);
  }
  return buffer;
}

test('extracts stable duration, channel, level and acoustic features from deterministic PCM', () => {
  const input = toneWav(440, { seconds: 0.12, channels: 2 });
  const first = extractAudioFeatures(input, { frameSize: 128, hopSize: 64 });
  const second = extractAudioFeatures(input, { frameSize: 128, hopSize: 64 });
  assert.deepEqual(first, second);
  assert.equal(first.sampleRate, 8000);
  assert.equal(first.channels, 2);
  assert.equal(first.bitDepth, 16);
  assert.equal(first.frameCount, 960);
  assert.equal(first.durationSeconds, 0.12);
  assert.ok(first.rms > 0.3 && first.rms < 0.4);
  assert.ok(first.peak >= 0.49 && first.peak <= 0.5);
  assert.equal(first.silenceRatio, 0);
  assert.ok(first.zeroCrossingRate > 0.08 && first.zeroCrossingRate < 0.14);
  assert.ok(first.spectralCentroidHz > 300 && first.spectralCentroidHz < 700);
  assert.ok(first.spectralRolloff85Hz >= first.spectralCentroidHz);
  assert.ok(first.analyzedFrames > 0);
  assert.equal(audioFeatureVector(first).length, 6);
});

test('supports 8-bit unsigned PCM and silent signals without NaN values', () => {
  const buffer = Buffer.alloc(46);
  buffer.write('RIFF', 0); buffer.writeUInt32LE(38, 4); buffer.write('WAVE', 8);
  buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22); buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(8000, 28);
  buffer.writeUInt16LE(1, 32); buffer.writeUInt16LE(8, 34); buffer.write('data', 36); buffer.writeUInt32LE(2, 40);
  buffer[44] = 128; buffer[45] = 128;
  const result = extractAudioFeatures(buffer);
  assert.equal(result.rms, 0);
  assert.equal(result.peak, 0);
  assert.equal(result.silenceRatio, 1);
  assert.equal(result.estimatedTempoBpm, null);
  assert.ok(Object.values(result).filter(value => typeof value === 'number').every(Number.isFinite));
});

test('rejects corrupt and unsupported WAV data with actionable errors', () => {
  assert.throws(() => extractAudioFeatures(Buffer.from('not audio')), /RIFF\/WAVE/);
  const bad = toneWav(220);
  bad.writeUInt16LE(6, 20);
  assert.throws(() => extractAudioFeatures(bad), /Unsupported WAV encoding/);
  const truncated = toneWav(220).subarray(0, 47);
  assert.throws(() => extractAudioFeatures(truncated), /Invalid WAV data chunk length/);
});

test('caps long-recording spectral work by deterministic temporal subsampling', () => {
  const result = extractAudioFeatures(toneWav(330, { seconds: 1 }), { frameSize: 128, hopSize: 32, maxFrames: 10 });
  assert.ok(result.analyzedFrames <= 10);
  assert.ok(result.sampledStride > 1);
});
