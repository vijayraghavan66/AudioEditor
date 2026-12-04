import test from 'node:test';
import assert from 'node:assert/strict';
import { loudnessArgs, masteringArgs, parseEbuR128 } from '../public/loudness.js';

test('parses FFmpeg EBU R128 summary metrics', () => {
  const result = parseEbuR128('Integrated loudness:\nI: -16.2 LUFS\nLRA: 3.4 LU\nTrue peak: -1.1 dBFS');
  assert.deepEqual(result, { integratedLufs: -16.2, loudnessRangeLu: 3.4, truePeakDbfs: -1.1 });
});

test('builds fixed-input loudness analysis command', () => {
  assert.deepEqual(loudnessArgs('render.wav'), ['-hide_banner','-nostdin','-i','render.wav','-map','0:a:0','-filter_complex','ebur128=peak=true','-f','null','-']);
});

test('mastering is standards target bounded and emits 24-bit PCM', () => {
  assert.deepEqual(masteringArgs('mix.wav','master.wav'), ['-hide_banner','-nostdin','-y','-i','mix.wav','-map','0:a:0','-af','loudnorm=I=-16:TP=-1:LRA=11:print_format=summary','-ar','48000','-c:a','pcm_s24le','master.wav']);
  assert.throws(() => masteringArgs('in','out',{targetLufs:1}), /Invalid mastering target/);
});
