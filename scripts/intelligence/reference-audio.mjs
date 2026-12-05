import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractAudioFeatures } from './audio-features.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEFAULTS = Object.freeze({ maxInputBytes:256 * 1024 * 1024, maxDurationSeconds:180, sampleRate:22_050,
  maxAnalysisFrames:8192, processTimeoutMs:120_000, energyWindowSeconds:1, maxEnergyPoints:180 });

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function positive(value, name, maximum = Infinity) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > maximum) throw new RangeError(`${name} must be greater than zero and at most ${maximum}`);
  return number;
}

function run(command, args, { signal, timeoutMs, maxOutputBytes = 1_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Reference audio analysis cancelled'));
    const child = spawn(command, args, { shell:false, windowsHide:true, stdio:['ignore','pipe','pipe'] });
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), timer, settled = false;
    const append = (current, chunk) => Buffer.concat([current, chunk.subarray(0, Math.max(0, maxOutputBytes - current.length))]);
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(result);
    };
    const abort = () => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 1000).unref(); finish(signal.reason ?? new Error('Reference audio analysis cancelled')); };
    signal?.addEventListener('abort', abort, { once:true });
    timer = setTimeout(() => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 1000).unref(); finish(new Error(`${path.basename(command)} timed out after ${timeoutMs}ms`)); }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
    child.on('error', error => finish(error));
    child.on('close', (code, closeSignal) => {
      if (code !== 0) finish(new Error(`${path.basename(command)} exited ${code ?? closeSignal}: ${stderr.toString('utf8').slice(-1200)}`));
      else finish(null, { stdout:stdout.toString('utf8'), stderr:stderr.toString('utf8') });
    });
  });
}

function wavePcm(buffer) {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') throw new Error('FFmpeg output was not a valid WAV file');
  let offset = 12, format = null, data = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4), size = buffer.readUInt32LE(offset + 4), start = offset + 8;
    if (start + size > buffer.length) throw new Error('FFmpeg output contained an incomplete WAV chunk');
    if (id === 'fmt ') format = { encoding:buffer.readUInt16LE(start), channels:buffer.readUInt16LE(start + 2), sampleRate:buffer.readUInt32LE(start + 4), bits:buffer.readUInt16LE(start + 14) };
    if (id === 'data') { data = { start, size }; break; }
    offset = start + size + (size & 1);
  }
  if (!format || !data || format.encoding !== 1 || format.channels !== 1 || format.bits !== 16) throw new Error('Expected FFmpeg mono 16-bit PCM WAV');
  return { ...format, ...data, frameCount:Math.floor(data.size / 2) };
}

function describeEnergy(wav, { windowSeconds, maxPoints }) {
  const totalWindows = Math.ceil(wav.frameCount / (wav.sampleRate * windowSeconds));
  const stride = Math.max(1, Math.ceil(totalWindows / maxPoints));
  const points = [];
  let windowIndex = 0, lowPass = 0, samplesInWindow = 0, totalPower = 0, lowPower = 0, selectedPower = 0, selectedLowPower = 0, selectedCount = 0;
  const alpha = 1 - Math.exp(-2 * Math.PI * 160 / wav.sampleRate);
  const finishWindow = () => {
    if (!samplesInWindow) return;
    const rms = Math.sqrt(totalPower / samplesInWindow), bassRms = Math.sqrt(lowPower / samplesInWindow);
    if (windowIndex % stride === 0) { points.push({ timeSeconds:Number((windowIndex * windowSeconds).toFixed(2)), rms:Number(rms.toFixed(5)), lowBandRms:Number(bassRms.toFixed(5)) }); selectedPower += totalPower; selectedLowPower += lowPower; selectedCount += samplesInWindow; }
    windowIndex++; samplesInWindow = 0; totalPower = 0; lowPower = 0;
  };
  const windowFrames = Math.max(1, Math.round(wav.sampleRate * windowSeconds));
  for (let frame = 0; frame < wav.frameCount; frame++) {
    const sample = bufferSample(wav, frame);
    lowPass += alpha * (sample - lowPass);
    totalPower += sample * sample; lowPower += lowPass * lowPass; samplesInWindow++;
    if (samplesInWindow >= windowFrames) finishWindow();
  }
  finishWindow();
  const rms = selectedCount ? Math.sqrt(selectedPower / selectedCount) : 0;
  const bassRms = selectedCount ? Math.sqrt(selectedLowPower / selectedCount) : 0;
  return { points, overallRms:rms, lowBandRms:bassRms, lowBandEnergyRatio:rms > 0 ? Math.min(1, bassRms / rms) : 0 };

  function bufferSample(w, frame) { return w.buffer.readInt16LE(w.start + frame * 2) / 32768; }
}

/**
 * Analyze a user-authorized local reference recording without model calls.
 * Returns acoustic evidence, not a transcription, source separation, or music-copying representation.
 */
export async function analyzeReferenceAudio({ inputPath, ffmpegPath = process.env.FFMPEG_PATH ?? 'ffmpeg',
  ffprobePath = process.env.FFPROBE_PATH ?? 'ffprobe', workspace = tmpdir(), signal, onProgress = () => {},
  maxInputBytes = DEFAULTS.maxInputBytes, maxDurationSeconds = DEFAULTS.maxDurationSeconds,
  sampleRate = DEFAULTS.sampleRate, maxAnalysisFrames = DEFAULTS.maxAnalysisFrames,
  processTimeoutMs = DEFAULTS.processTimeoutMs, energyWindowSeconds = DEFAULTS.energyWindowSeconds,
  maxEnergyPoints = DEFAULTS.maxEnergyPoints } = {}) {
  if (!inputPath) throw new TypeError('inputPath is required');
  if (signal?.aborted) throw signal.reason ?? new Error('Reference audio analysis cancelled');
  maxInputBytes = positive(maxInputBytes, 'maxInputBytes');
  maxDurationSeconds = positive(maxDurationSeconds, 'maxDurationSeconds', 3600);
  sampleRate = Math.floor(positive(sampleRate, 'sampleRate', 48_000));
  processTimeoutMs = Math.floor(positive(processTimeoutMs, 'processTimeoutMs', 600_000));
  energyWindowSeconds = positive(energyWindowSeconds, 'energyWindowSeconds', 30);
  maxEnergyPoints = Math.floor(positive(maxEnergyPoints, 'maxEnergyPoints', 360));

  const source = await realpath(inputPath), info = await stat(source);
  if (!info.isFile()) throw new Error('Reference audio must be a regular file');
  if (info.size > maxInputBytes) throw new Error(`Reference audio exceeds configured input limit of ${maxInputBytes} bytes`);
  const temporaryRoot = await realpath(workspace);
  if (inside(repoRoot, temporaryRoot)) throw new Error('Reference audio workspace must be outside the application repository');
  const temporaryDirectory = await mkdtemp(path.join(temporaryRoot, 'cinescore-reference-'));
  const pcmPath = path.join(temporaryDirectory, 'reference-mono.wav');
  try {
    await onProgress({ stage:'probe', state:'running', completed:0, total:1 });
    const probeRun = await run(ffprobePath, ['-v','error','-show_format','-show_streams','-of','json',source], { signal, timeoutMs:processTimeoutMs, maxOutputBytes:2_000_000 });
    const probe = JSON.parse(probeRun.stdout), streams = (probe.streams ?? []).filter(stream => stream.codec_type === 'audio');
    const durationSeconds = Number(probe.format?.duration ?? streams[0]?.duration);
    if (!streams.length) throw new Error('Reference file has no audio stream');
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) throw new Error('Reference audio has no valid duration');
    if (durationSeconds > maxDurationSeconds) throw new Error(`Reference audio duration exceeds configured limit of ${maxDurationSeconds} seconds`);
    const sourceMetadata = { durationSeconds, codec:streams[0].codec_name ?? null, sampleRate:Number(streams[0].sample_rate) || null,
      channels:Number(streams[0].channels) || null, format:probe.format?.format_name ?? null };
    await onProgress({ stage:'probe', state:'complete', completed:1, total:1, metadata:sourceMetadata });

    await onProgress({ stage:'decode', state:'running', completed:0, total:1 });
    await run(ffmpegPath, ['-hide_banner','-loglevel','error','-i',source,'-map','0:a:0','-vn','-ac','1','-ar',String(sampleRate),'-t',String(maxDurationSeconds),'-c:a','pcm_s16le','-f','wav','-y',pcmPath], { signal, timeoutMs:processTimeoutMs, maxOutputBytes:64_000 });
    if (signal?.aborted) throw signal.reason ?? new Error('Reference audio analysis cancelled');
    const decodedStat = await stat(pcmPath);
    const maximumPcmBytes = sampleRate * 2 * maxDurationSeconds + 64_000;
    if (decodedStat.size > maximumPcmBytes) throw new Error('Normalized reference audio exceeded the configured decode limit');
    const pcm = await readFile(pcmPath);
    const wav = { ...wavePcm(pcm), buffer:pcm };
    const features = extractAudioFeatures(pcm, { maxFrames:maxAnalysisFrames });
    const energy = describeEnergy(wav, { windowSeconds:energyWindowSeconds, maxPoints:maxEnergyPoints });
    await onProgress({ stage:'decode', state:'complete', completed:1, total:1 });

    const tempo = features.estimatedTempoBpm;
    const bpmConfidence = tempo === null ? 'unavailable' : features.durationSeconds < 8 ? 'low' : features.durationSeconds < 20 ? 'low' : 'heuristic';
    const crestFactor = features.rms > 0 ? features.peak / features.rms : 0;
    const spectralCharacter = features.spectralCentroidHz < 1200 ? 'low-weighted' : features.spectralCentroidHz < 3500 ? 'mid-weighted' : 'bright-weighted';
    return {
      source:sourceMetadata,
      rhythm:{ estimatedTempoBpm:tempo, tempoConfidence:bpmConfidence, basis:'Autocorrelation of the amplitude envelope; confirm by listening.',
        groove:'Not classified by this acoustic-only analyzer.' },
      bass:{ lowBandEnergyRatio:Number(energy.lowBandEnergyRatio.toFixed(3)), movement:energy.points.map(point=>({timeSeconds:point.timeSeconds,rms:point.lowBandRms})),
        basis:'Approximate one-pole low-pass energy below roughly 160 Hz; this does not identify bass notes or instrument.' },
      energy:{ overallRms:Number(features.rms.toFixed(5)), peak:Number(features.peak.toFixed(5)), crestFactor:Number(crestFactor.toFixed(3)),
        silenceRatio:Number(features.silenceRatio.toFixed(3)), progression:energy.points.map(({timeSeconds,rms})=>({timeSeconds,rms})),
        basis:`${energyWindowSeconds}-second mono RMS windows; not a musical section or emotion label.` },
      timbre:{ spectralCentroidHz:Number(features.spectralCentroidHz.toFixed(1)), spectralRolloff85Hz:Number(features.spectralRolloff85Hz.toFixed(1)),
        zeroCrossingRate:Number(features.zeroCrossingRate.toFixed(4)), broadCharacter:spectralCharacter,
        instrumentation:'Not identified. These global spectral measures cannot reliably distinguish instruments.' },
      melodicCharacteristics:{ analyzed:false, note:'No melody transcription, pitch sequence, or source fingerprint was created.' },
      limitations:['Analysis ran locally on a temporary mono PCM conversion; original recording was not modified.',
        'Tempo is an amplitude-envelope autocorrelation estimate and may report half-time/double-time or be unavailable.',
        'Bass movement is low-frequency energy, not note or bassline transcription.',
        'Instrumentation, groove, melody, structure, and emotional intent are not semantically classified.',
        'Do not use the report to reproduce a reference melody, recording, or arrangement.'],
    };
  } finally { await rm(temporaryDirectory, { recursive:true, force:true }).catch(() => {}); }
}

export const referenceAudioInternals = { DEFAULTS, wavePcm, describeEnergy };
