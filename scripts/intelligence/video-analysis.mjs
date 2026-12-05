import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, realpath, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function inside(parent, candidate) {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel));
}

function positiveNumber(value, name, max = Infinity) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0 || number > max) throw new RangeError(`${name} must be greater than zero and at most ${max}`);
  return number;
}

function fraction(value) {
  if (typeof value !== 'string') return null;
  const [n, d] = value.split('/').map(Number);
  return Number.isFinite(n) && Number.isFinite(d) && d !== 0 ? n / d : null;
}

/** Run a child process without a shell and bound both its lifetime and captured output. */
function run(command, args, { signal, timeoutMs, maxOutputBytes = 2_000_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? new Error('Video analysis cancelled'));
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = Buffer.alloc(0); let stderr = Buffer.alloc(0); let settled = false; let timer;
    const append = (current, chunk) => {
      const remaining = Math.max(0, maxOutputBytes - current.length);
      return Buffer.concat([current, chunk.subarray(0, remaining)]);
    };
    const finish = (error, result) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(result);
    };
    const abort = () => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 1500).unref(); finish(signal.reason ?? new Error('Video analysis cancelled')); };
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 1500).unref(); finish(new Error(`${path.basename(command)} timed out after ${timeoutMs}ms`)); }, timeoutMs);
    timer.unref?.();
    child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
    child.on('error', error => finish(error));
    child.on('close', (code, closeSignal) => {
      if (code !== 0) finish(new Error(`${path.basename(command)} exited ${code ?? closeSignal}: ${stderr.toString('utf8').slice(-1500)}`));
      else finish(null, { stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8') });
    });
  });
}

function normalizeProbe(probe) {
  const streams = Array.isArray(probe.streams) ? probe.streams : [];
  const videos = streams.filter(stream => stream.codec_type === 'video');
  const audios = streams.filter(stream => stream.codec_type === 'audio');
  const primary = videos[0];
  const duration = Number(probe.format?.duration ?? primary?.duration);
  if (!primary || !Number.isFinite(duration) || duration <= 0) throw new Error('Input must contain a video stream with a valid duration');
  const fps = fraction(primary.avg_frame_rate) ?? fraction(primary.r_frame_rate);
  return {
    durationSeconds: duration,
    frameRate: fps,
    width: Number(primary.width) || null,
    height: Number(primary.height) || null,
    videoStreams: videos.map((stream, index) => ({ index: Number(stream.index), codec: stream.codec_name ?? null, width: Number(stream.width) || null, height: Number(stream.height) || null, frameRate: fraction(stream.avg_frame_rate) ?? fraction(stream.r_frame_rate), startSeconds: Number(stream.start_time) || 0, isPrimary: index === 0 })),
    audioStreams: audios.map(stream => ({ index: Number(stream.index), codec: stream.codec_name ?? null, sampleRate: Number(stream.sample_rate) || null, channels: Number(stream.channels) || null, language: stream.tags?.language ?? null, startSeconds: Number(stream.start_time) || 0 })),
  };
}

function sceneTimesFromLog(log, duration, minimumGap) {
  const times = [...log.matchAll(/pts_time:([0-9]+(?:\.[0-9]+)?)/g)].map(match => Number(match[1]));
  const unique = [];
  for (const time of times) {
    if (time >= minimumGap && time <= duration - minimumGap && (!unique.length || time - unique.at(-1) >= minimumGap)) unique.push(time);
  }
  return unique;
}

function chooseFrameTimes(cuts, duration, { maxFrames, intervalSeconds }) {
  const times = new Map();
  const add = (time, reason) => {
    if (time < 0 || time >= duration || times.size >= maxFrames) return;
    const rounded = Math.round(time * 1000) / 1000;
    times.set(rounded, times.get(rounded) ? `${times.get(rounded)}, ${reason}` : reason);
  };
  const boundaries = [0, ...cuts, duration];
  const midpoints = boundaries.slice(0, -1).map((start, index) => (start + boundaries[index + 1]) / 2);
  const chosenMidpoints = midpoints.length <= maxFrames ? midpoints : Array.from({ length: maxFrames }, (_, i) => midpoints[Math.round(i * (midpoints.length - 1) / Math.max(1, maxFrames - 1))]);
  for (const midpoint of chosenMidpoints) add(midpoint, 'scene representative');
  for (const cut of cuts) { add(cut - 0.4, 'before scene boundary'); add(cut + 0.15, 'after scene boundary'); }
  for (let t = intervalSeconds / 2; t < duration && times.size < maxFrames; t += intervalSeconds) add(t, 'uniform sample');
  return [...times].sort(([a], [b]) => a - b).slice(0, maxFrames).map(([timestampSeconds, reason]) => ({ timestampSeconds, reason }));
}

/**
 * Inspect a local video and materialize bounded analysis assets outside the repository.
 * This produces technical metadata only; frames require a separate vision provider for semantics.
 */
export async function analyzeVideo({
  inputPath,
  workspace = process.env.CINESCORE_MEDIA_WORKSPACE ?? path.join(tmpdir(), 'cinescore-media'),
  jobId = randomUUID(),
  ffmpegPath = process.env.FFMPEG_PATH ?? 'ffmpeg',
  ffprobePath = process.env.FFPROBE_PATH ?? 'ffprobe',
  signal,
  maxInputBytes = 4 * 1024 ** 3,
  maxDurationSeconds = 60 * 60,
  maxFrames = 48,
  frameIntervalSeconds = 10,
  maxDimension = 1024,
  sceneThreshold = 0.32,
  minSceneGapSeconds = 0.75,
  processTimeoutMs = 120_000,
  onProgress = () => {},
} = {}) {
  if (signal?.aborted) throw signal.reason ?? new Error('Video analysis cancelled');
  if (!inputPath) throw new TypeError('inputPath is required');
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(jobId)) throw new TypeError('jobId must contain only letters, numbers, underscore or hyphen');
  maxInputBytes = positiveNumber(maxInputBytes, 'maxInputBytes');
  maxDurationSeconds = positiveNumber(maxDurationSeconds, 'maxDurationSeconds');
  maxFrames = Math.floor(positiveNumber(maxFrames, 'maxFrames', 256));
  frameIntervalSeconds = positiveNumber(frameIntervalSeconds, 'frameIntervalSeconds');
  maxDimension = Math.floor(positiveNumber(maxDimension, 'maxDimension', 4096));
  sceneThreshold = positiveNumber(sceneThreshold, 'sceneThreshold', 1);
  minSceneGapSeconds = positiveNumber(minSceneGapSeconds, 'minSceneGapSeconds');
  processTimeoutMs = Math.floor(positiveNumber(processTimeoutMs, 'processTimeoutMs'));

  const source = await realpath(inputPath);
  const sourceInfo = await stat(source);
  if (!sourceInfo.isFile()) throw new Error('Input path must be a regular file');
  if (sourceInfo.size > maxInputBytes) throw new Error(`Video exceeds configured input limit of ${maxInputBytes} bytes`);

  await mkdir(workspace, { recursive: true });
  const workspacePath = await realpath(workspace);
  if (inside(moduleRoot, workspacePath)) throw new Error('Media workspace must be outside the application repository');
  const jobDirectory = path.join(workspacePath, jobId);
  await mkdir(jobDirectory, { recursive: true });
  const framesDirectory = path.join(jobDirectory, 'frames');
  await mkdir(framesDirectory, { recursive: true });
  const base = { sourcePath: source, jobId, jobDirectory, limitations: [] };

  await onProgress({ stage: 'probe', state: 'running', completed: 0, total: 1 });
  const probeRun = await run(ffprobePath, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', source], { signal, timeoutMs: processTimeoutMs, maxOutputBytes: 8_000_000 });
  const metadata = normalizeProbe(JSON.parse(probeRun.stdout));
  if (metadata.durationSeconds > maxDurationSeconds) throw new Error(`Video duration exceeds configured limit of ${maxDurationSeconds} seconds`);
  await onProgress({ stage: 'probe', state: 'complete', completed: 1, total: 1, metadata });

  let cuts = [];
  await onProgress({ stage: 'scene_detection', state: 'running', completed: 0, total: 1 });
  try {
    const filter = `select='gt(scene,${sceneThreshold})',showinfo`;
    const detection = await run(ffmpegPath, ['-hide_banner', '-nostats', '-i', source, '-an', '-vf', filter, '-f', 'null', '-'], { signal, timeoutMs: processTimeoutMs, maxOutputBytes: 2_000_000 });
    cuts = sceneTimesFromLog(detection.stderr, metadata.durationSeconds, minSceneGapSeconds);
  } catch (error) {
    if (signal?.aborted) throw error;
    base.limitations.push(`Scene boundary detection failed: ${error.message}`);
  }
  await onProgress({ stage: 'scene_detection', state: 'complete', completed: 1, total: 1, detectedBoundaries: cuts.length });
  const sceneBounds = [0, ...cuts, metadata.durationSeconds];
  const scenes = sceneBounds.slice(0, -1).map((startSeconds, index) => ({ index, startSeconds, endSeconds: sceneBounds[index + 1], durationSeconds: sceneBounds[index + 1] - startSeconds, boundary: index === 0 ? 'video start' : 'ffmpeg scene-change heuristic' }));

  const selections = chooseFrameTimes(cuts, metadata.durationSeconds, { maxFrames, intervalSeconds: frameIntervalSeconds });
  const frames = [];
  await onProgress({ stage: 'frames', state: 'running', completed: 0, total: selections.length });
  for (let i = 0; i < selections.length; i++) {
    if (signal?.aborted) throw signal.reason ?? new Error('Video analysis cancelled');
    const { timestampSeconds, reason } = selections[i];
    const filename = `frame-${String(i + 1).padStart(3, '0')}-${String(Math.round(timestampSeconds * 1000)).padStart(9, '0')}ms.jpg`;
    const framePath = path.join(framesDirectory, filename);
    await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-ss', timestampSeconds.toFixed(3), '-i', source, '-map', '0:v:0', '-frames:v', '1', '-vf', `scale='min(${maxDimension},iw)':'min(${maxDimension},ih)':force_original_aspect_ratio=decrease`, '-q:v', '4', '-y', framePath], { signal, timeoutMs: processTimeoutMs, maxOutputBytes: 64_000 });
    const frameInfo = await stat(framePath);
    if (!frameInfo.size) throw new Error(`FFmpeg produced an empty representative frame at ${timestampSeconds}s`);
    frames.push({ timestampSeconds, path: framePath, reason, sizeBytes: frameInfo.size });
    await onProgress({ stage: 'frames', state: 'running', completed: i + 1, total: selections.length, timestampSeconds });
  }
  await onProgress({ stage: 'frames', state: 'complete', completed: frames.length, total: selections.length });

  let extractedAudio = null;
  if (metadata.audioStreams.length) {
    await onProgress({ stage: 'audio', state: 'running', completed: 0, total: 1 });
    const audioPath = path.join(jobDirectory, 'audio-analysis.wav');
    await run(ffmpegPath, ['-hide_banner', '-loglevel', 'error', '-i', source, '-map', '0:a:0', '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', '-y', audioPath], { signal, timeoutMs: processTimeoutMs, maxOutputBytes: 64_000 });
    const audioInfo = await stat(audioPath);
    extractedAudio = { path: audioPath, sampleRate: 16000, channels: 1, sizeBytes: audioInfo.size, purpose: 'local audio analysis input' };
    await onProgress({ stage: 'audio', state: 'complete', completed: 1, total: 1 });
  } else {
    base.limitations.push('No audio stream was present; no analysis audio was extracted.');
    await onProgress({ stage: 'audio', state: 'skipped', completed: 0, total: 0, reason: 'No audio stream present' });
  }

  base.limitations.push('Scene boundaries are FFmpeg visual-change heuristics, not semantic scene understanding.');
  base.limitations.push('Representative frames and extracted audio have not been interpreted; a configured vision/audio provider is required for semantic analysis.');
  if (extractedAudio) base.limitations.push('Only the first audio stream was extracted and downmixed; dialogue, music, and sound effects are not separated.');
  return { ...base, metadata, scenes, frames, extractedAudio, analysis: { sceneThreshold, minSceneGapSeconds, frameIntervalSeconds, maxFrames, sampledFrameCount: frames.length } };
}

/** Measure silence intervals and basic loudness on an extracted local mono track. */
export async function analyzeExtractedAudio({ inputPath, ffmpegPath = process.env.FFMPEG_PATH ?? 'ffmpeg', signal, timeoutMs = 120_000 } = {}) {
  if (typeof inputPath !== 'string' || !inputPath) throw new TypeError('inputPath is required');
  const source = await realpath(inputPath);
  const result = await run(ffmpegPath, ['-hide_banner','-nostats','-i',source,'-af','silencedetect=noise=-45dB:d=0.35,volumedetect','-f','null','-'], { signal, timeoutMs, maxOutputBytes:2_000_000 });
  const log=result.stderr;
  const starts=[...log.matchAll(/silence_start:\s*([0-9]+(?:\.[0-9]+)?)/g)].map(match=>Number(match[1]));
  const ends=[...log.matchAll(/silence_end:\s*([0-9]+(?:\.[0-9]+)?)/g)].map(match=>Number(match[1]));
  const silences=[];
  for(let index=0;index<starts.length;index++){
    const startSeconds=starts[index], endSeconds=ends[index]??null;
    if(Number.isFinite(startSeconds)&& (endSeconds===null||Number.isFinite(endSeconds)) && (endSeconds===null||endSeconds>=startSeconds)) silences.push({startSeconds,endSeconds});
  }
  const volume = pattern => { const match=log.match(pattern); return match&&match[1]!=='-inf'?Number(match[1]):null; };
  return {silences,meanVolumeDb:volume(/mean_volume:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dB/),maxVolumeDb:volume(/max_volume:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dB/),method:'ffmpeg-silencedetect+volumedetect',limitations:['This is signal-level silence/loudness analysis only; it does not identify dialogue, music, or sound effects, and it does not separate sources.']};
}

export const videoAnalysisInternals = { normalizeProbe, sceneTimesFromLog, chooseFrameTimes };
