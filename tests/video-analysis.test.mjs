import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeExtractedAudio, analyzeVideo, videoAnalysisInternals } from '../scripts/intelligence/video-analysis.mjs';

const hasFfmpeg = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0
  && spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

test('normalizes technical stream metadata and frame selection', () => {
  const metadata = videoAnalysisInternals.normalizeProbe({
    format: { duration: '12.5' },
    streams: [
      { index: 0, codec_type: 'video', codec_name: 'h264', width: 640, height: 360, avg_frame_rate: '24000/1001', r_frame_rate: '24/1' },
      { index: 1, codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2 },
    ],
  });
  assert.equal(metadata.durationSeconds, 12.5);
  assert.ok(Math.abs(metadata.frameRate - 23.976) < 0.001);
  assert.equal(metadata.audioStreams[0].sampleRate, 48000);
  const selections = videoAnalysisInternals.chooseFrameTimes([5], 10, { maxFrames: 6, intervalSeconds: 4 });
  assert.ok(selections.length <= 6);
  assert.ok(selections.some(frame => frame.reason.includes('before scene boundary')));
  assert.ok(selections.some(frame => frame.reason.includes('after scene boundary')));
});

test('deduplicates FFmpeg scene timestamps and discards endpoints', () => {
  const log = '[Parsed_showinfo_1] n:0 pts:1 pts_time:0.0417\n[Parsed_showinfo_1] n:1 pts:30 pts_time:1.2500\n[Parsed_showinfo_1] n:2 pts:31 pts_time:1.2700\n[Parsed_showinfo_1] n:3 pts:90 pts_time:3.7500';
  assert.deepEqual(videoAnalysisInternals.sceneTimesFromLog(log, 4, 0.75), [1.25]);
});

test('rejects a workspace inside the source repository', async () => {
  await assert.rejects(() => analyzeVideo({ inputPath: fileURLToPath(import.meta.url), workspace: path.resolve('.') }), /outside the application repository/);
});

test('honors cancellation before creating any analysis job', async () => {
  const controller = new AbortController();
  controller.abort(new Error('cancelled by task'));
  await assert.rejects(() => analyzeVideo({ inputPath: fileURLToPath(import.meta.url), signal: controller.signal }), /cancelled by task/);
});

test('analyzes a deterministic synthetic two-scene clip and extracts bounded assets', { skip: !hasFfmpeg && 'FFmpeg and FFprobe are required for the media integration test' }, async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'cinescore-video-test-'));
  try {
    const input = path.join(root, 'two-scenes.mp4');
    const fixture = spawnSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=red:s=320x180:r=24:d=1',
      '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=1',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map', '[v]', '-map', '2:a:0', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', input,
    ], { encoding: 'utf8' });
    assert.equal(fixture.status, 0, fixture.stderr);
    const result = await analyzeVideo({ inputPath: input, workspace: path.join(root, 'workspace'), jobId: 'known-cuts', maxFrames: 8, frameIntervalSeconds: 5 });
    assert.ok(Math.abs(result.metadata.durationSeconds - 2) < 0.1);
    assert.equal(result.metadata.videoStreams.length, 1);
    assert.equal(result.metadata.audioStreams.length, 1);
    assert.ok(result.scenes.length >= 2, `expected detected cut near 1 second, got ${JSON.stringify(result.scenes)}`);
    assert.ok(result.scenes.some(scene => Math.abs(scene.startSeconds - 1) < 0.1));
    assert.ok(result.frames.length > 0 && result.frames.length <= 8);
    assert.ok(result.frames.every(frame => frame.timestampSeconds >= 0 && frame.timestampSeconds < 2));
    assert.ok(result.extractedAudio?.path.endsWith('audio-analysis.wav'));
    assert.ok(result.limitations.some(text => text.includes('not semantic scene understanding')));
    assert.ok(result.limitations.some(text => text.includes('vision/audio provider')));
    assert.equal((await readFile(result.frames[0].path)).subarray(0, 2).toString('hex'), 'ffd8');
    const audioAnalysis=await analyzeExtractedAudio({inputPath:result.extractedAudio.path});
    assert.equal(audioAnalysis.method,'ffmpeg-silencedetect+volumedetect');
    assert.equal(typeof audioAnalysis.meanVolumeDb,'number');
    assert.ok(audioAnalysis.limitations.some(text=>text.includes('does not identify dialogue')));
  } finally { await rm(root, { recursive: true, force: true }); }
});
