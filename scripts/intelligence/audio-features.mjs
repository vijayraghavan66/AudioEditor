import { readFile } from 'node:fs/promises';

const FEATURE_VERSION = 1;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function parseWav(buffer) {
  if (!Buffer.isBuffer(buffer)) buffer = Buffer.from(buffer);
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new TypeError('Expected a RIFF/WAVE audio buffer');
  }
  const limit = Math.min(buffer.length, buffer.readUInt32LE(4) + 8);
  let format = null, data = null;
  for (let offset = 12; offset + 8 <= limit;) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const start = offset + 8, end = start + size;
    if (end > limit || end < start) throw new RangeError(`Invalid WAV ${id} chunk length`);
    if (id === 'fmt ') {
      if (size < 16) throw new RangeError('Invalid WAV fmt chunk');
      let encoding = buffer.readUInt16LE(start);
      const channels = buffer.readUInt16LE(start + 2);
      const sampleRate = buffer.readUInt32LE(start + 4);
      const blockAlign = buffer.readUInt16LE(start + 12);
      const bitsPerSample = buffer.readUInt16LE(start + 14);
      if (encoding === 0xfffe && size >= 40) encoding = buffer.readUInt16LE(start + 24);
      if (!channels || channels > 32 || !sampleRate || !blockAlign || !bitsPerSample) throw new RangeError('Invalid WAV format values');
      if (![1, 3].includes(encoding)) throw new TypeError(`Unsupported WAV encoding ${encoding}`);
      if (encoding === 1 && ![8, 16, 24, 32].includes(bitsPerSample)) throw new TypeError(`Unsupported PCM bit depth ${bitsPerSample}`);
      if (encoding === 3 && ![32, 64].includes(bitsPerSample)) throw new TypeError(`Unsupported float bit depth ${bitsPerSample}`);
      const bytesPerSample = bitsPerSample / 8;
      if (blockAlign < channels * bytesPerSample) throw new RangeError('Invalid WAV block alignment');
      format = { encoding, channels, sampleRate, blockAlign, bitsPerSample, bytesPerSample };
    } else if (id === 'data' && !data) data = { start, size };
    offset = end + (size & 1);
  }
  if (!format || !data) throw new RangeError('WAV must contain fmt and data chunks');
  const frameCount = Math.floor(data.size / format.blockAlign);
  if (!frameCount) throw new RangeError('WAV contains no complete audio frames');
  return { ...format, frameCount, dataStart: data.start, dataBytes: data.size };
}

function sampleAt(buffer, wav, frame, channel) {
  const offset = wav.dataStart + frame * wav.blockAlign + channel * wav.bytesPerSample;
  if (wav.encoding === 3) return wav.bitsPerSample === 32 ? buffer.readFloatLE(offset) : buffer.readDoubleLE(offset);
  switch (wav.bitsPerSample) {
    case 8: return (buffer.readUInt8(offset) - 128) / 128;
    case 16: return buffer.readInt16LE(offset) / 32768;
    case 24: {
      let value = buffer.readUIntLE(offset, 3);
      if (value & 0x800000) value -= 0x1000000;
      return value / 8388608;
    }
    case 32: return buffer.readInt32LE(offset) / 2147483648;
    default: return 0;
  }
}

function frameRms(buffer, wav, start, length) {
  let sum = 0;
  for (let i = 0; i < length; i++) {
    let mono = 0;
    for (let c = 0; c < wav.channels; c++) mono += sampleAt(buffer, wav, start + i, c);
    mono /= wav.channels;
    sum += mono * mono;
  }
  return Math.sqrt(sum / Math.max(1, length));
}

function spectrum(buffer, wav, start, length) {
  let n = 1;
  while (n < length) n <<= 1;
  const real = new Float64Array(n), imag = new Float64Array(n);
  for (let i = 0; i < length; i++) {
    let mono = 0;
    for (let c = 0; c < wav.channels; c++) mono += sampleAt(buffer, wav, start + i, c);
    mono /= wav.channels;
    const window = length > 1 ? 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (length - 1)) : 1;
    real[i] = mono * window;
  }
  // In-place radix-2 FFT keeps indexing practical for long, bounded frame scans.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [real[i], real[j]] = [real[j], real[i]]; [imag[i], imag[j]] = [imag[j], imag[i]]; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = -2 * Math.PI / size;
    const stepReal = Math.cos(angle), stepImag = Math.sin(angle);
    for (let base = 0; base < n; base += size) {
      let twiddleReal = 1, twiddleImag = 0;
      for (let offset = 0; offset < size / 2; offset++) {
        const even = base + offset, odd = even + size / 2;
        const oddReal = real[odd] * twiddleReal - imag[odd] * twiddleImag;
        const oddImag = real[odd] * twiddleImag + imag[odd] * twiddleReal;
        real[odd] = real[even] - oddReal; imag[odd] = imag[even] - oddImag;
        real[even] += oddReal; imag[even] += oddImag;
        [twiddleReal, twiddleImag] = [twiddleReal * stepReal - twiddleImag * stepImag, twiddleReal * stepImag + twiddleImag * stepReal];
      }
    }
  }
  let weighted = 0, magnitudeSum = 0, total = 0;
  const bins = Math.floor(n / 2), magnitudes = new Float64Array(bins + 1);
  for (let k = 1; k <= bins; k++) {
    const magnitude = Math.hypot(real[k], imag[k]);
    magnitudes[k] = magnitude;
    total += magnitude;
    weighted += magnitude * (k * wav.sampleRate / n);
  }
  if (!total) return { centroidHz: 0, rolloffHz: 0 };
  let accumulated = 0, rolloff = 0;
  for (let k = 1; k <= bins; k++) {
    accumulated += magnitudes[k];
    if (accumulated >= total * 0.85) { rolloff = k * wav.sampleRate / n; break; }
  }
  return { centroidHz: weighted / total, rolloffHz: rolloff };
}

function estimateTempo(envelope, hopSeconds) {
  if (envelope.length < 8) return null;
  const mean = envelope.reduce((sum, value) => sum + value, 0) / envelope.length;
  const centered = envelope.map(value => Math.max(0, value - mean));
  let best = { score: 0, bpm: null };
  for (let bpm = 40; bpm <= 240; bpm++) {
    const lag = Math.round(60 / bpm / hopSeconds);
    if (lag < 1 || lag >= centered.length) continue;
    let score = 0, normA = 0, normB = 0;
    for (let i = lag; i < centered.length; i++) {
      const a = centered[i], b = centered[i - lag];
      score += a * b; normA += a * a; normB += b * b;
    }
    const normalized = score / Math.sqrt(Math.max(1e-18, normA * normB));
    if (normalized > best.score) best = { score: normalized, bpm };
  }
  return best.score >= 0.08 ? best.bpm : null;
}

/** Analyze PCM or IEEE-float RIFF/WAVE data without external codecs or ML weights. */
export function extractAudioFeatures(input, { frameSize = 512, hopSize = 256, maxFrames = 8192 } = {}) {
  const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const wav = parseWav(buffer);
  frameSize = Math.max(64, Math.floor(frameSize));
  hopSize = Math.max(1, Math.floor(hopSize));
  maxFrames = Math.max(1, Math.floor(maxFrames));
  // Keep feature cost bounded for long recordings by evenly sampling the timeline.
  const naturalFrames = Math.max(1, Math.ceil(Math.max(0, wav.frameCount - frameSize) / hopSize) + 1);
  const stride = naturalFrames > maxFrames ? Math.ceil(naturalFrames / maxFrames) : 1;
  const actualHop = hopSize * stride;
  const envelope = [], frameStats = [];
  let sumSquares = 0, count = 0, peak = 0, zc = 0, previous = 0;
  for (let frame = 0; frame < wav.frameCount; frame++) {
    let mono = 0;
    for (let c = 0; c < wav.channels; c++) {
      const value = sampleAt(buffer, wav, frame, c);
      if (!Number.isFinite(value)) continue;
      mono += value / wav.channels;
      peak = Math.max(peak, Math.abs(value));
      sumSquares += value * value;
      count++;
    }
    if (frame && ((mono >= 0) !== (previous >= 0))) zc++;
    previous = mono;
  }
  for (let start = 0; start < wav.frameCount; start += actualHop) {
    const length = Math.min(frameSize, wav.frameCount - start);
    if (length < Math.min(frameSize, 64)) continue;
    const rms = frameRms(buffer, wav, start, length);
    envelope.push(rms);
    frameStats.push(spectrum(buffer, wav, start, length));
  }
  const rms = count ? Math.sqrt(sumSquares / count) : 0;
  const centroidHz = frameStats.length ? frameStats.reduce((sum, item) => sum + item.centroidHz, 0) / frameStats.length : 0;
  const rolloffHz = frameStats.length ? frameStats.reduce((sum, item) => sum + item.rolloffHz, 0) / frameStats.length : 0;
  const hopSeconds = actualHop / wav.sampleRate;
  return {
    version: FEATURE_VERSION,
    format: 'wav',
    encoding: wav.encoding === 1 ? 'pcm' : 'float',
    sampleRate: wav.sampleRate,
    channels: wav.channels,
    bitDepth: wav.bitsPerSample,
    frameCount: wav.frameCount,
    durationSeconds: wav.frameCount / wav.sampleRate,
    rms: Number.isFinite(rms) ? rms : 0,
    peak: Number.isFinite(peak) ? peak : 0,
    silenceRatio: envelope.length ? envelope.filter(value => value <= 0.001).length / envelope.length : (rms <= 0.001 ? 1 : 0),
    zeroCrossingRate: wav.frameCount > 1 ? zc / (wav.frameCount - 1) : 0,
    spectralCentroidHz: Number.isFinite(centroidHz) ? centroidHz : 0,
    spectralRolloff85Hz: Number.isFinite(rolloffHz) ? rolloffHz : 0,
    estimatedTempoBpm: estimateTempo(envelope, hopSeconds),
    analyzedFrames: frameStats.length,
    sampledStride: stride,
  };
}

export async function extractAudioFeaturesFromFile(path, options) {
  return extractAudioFeatures(await readFile(path), options);
}

export const audioFeatureVector = features => [
  Math.log1p(Math.max(0, Number(features.durationSeconds) || 0)),
  Math.log1p(Math.max(0, Number(features.rms) || 0) * 100),
  clamp(Number(features.zeroCrossingRate) || 0, 0, 1),
  Math.log1p(Math.max(0, Number(features.spectralCentroidHz) || 0)),
  Math.log1p(Math.max(0, Number(features.spectralRolloff85Hz) || 0)),
  clamp((Number(features.estimatedTempoBpm) || 0) / 240, 0, 1),
];
