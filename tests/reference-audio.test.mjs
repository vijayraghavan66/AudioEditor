import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { analyzeReferenceAudio, referenceAudioInternals } from '../scripts/intelligence/reference-audio.mjs';

const hasFfmpeg = spawnSync(process.env.FFMPEG_PATH??'ffmpeg',['-version'],{stdio:'ignore'}).status===0
  && spawnSync(process.env.FFPROBE_PATH??'ffprobe',['-version'],{stdio:'ignore'}).status===0;

function fixtureWav(durationSeconds = 8) {
  const sampleRate = 22_050, frames = Math.floor(sampleRate * durationSeconds), dataBytes = frames * 2;
  const wav = Buffer.alloc(44 + dataBytes);
  wav.write('RIFF',0); wav.writeUInt32LE(36 + dataBytes,4); wav.write('WAVE',8);
  wav.write('fmt ',12); wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(sampleRate,24); wav.writeUInt32LE(sampleRate * 2,28); wav.writeUInt16LE(2,32); wav.writeUInt16LE(16,34);
  wav.write('data',36); wav.writeUInt32LE(dataBytes,40);
  for (let i=0;i<frames;i++) {
    const t=i/sampleRate, pulse=t%0.5<0.14, amp=t<2?.08:(pulse?.72:.05);
    const sample=amp*(.65*Math.sin(2*Math.PI*55*t)+.35*Math.sin(2*Math.PI*440*t));
    wav.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(sample*32767))),44+i*2);
  }
  return wav;
}

test('reads normalized PCM and computes bounded energy and low-band measures', () => {
  const wav=fixtureWav(.2), parsed=referenceAudioInternals.wavePcm(wav);
  assert.equal(parsed.channels,1);assert.equal(parsed.sampleRate,22_050);assert.equal(parsed.frameCount,4_410);
  const energy=referenceAudioInternals.describeEnergy({...parsed,buffer:wav},{windowSeconds:.1,maxPoints:5});
  assert.equal(energy.points.length,2);assert.ok(energy.lowBandEnergyRatio>0);assert.ok(energy.overallRms>0);
});

test('analyzes a synthetic reference locally and labels semantic limits', { skip: !hasFfmpeg }, async t => {
  const root=await mkdtemp(path.join(tmpdir(),'cinescore-ref-audio-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const input=path.join(root,'pulse.wav');await writeFile(input,fixtureWav());
  const progress=[];
  const result=await analyzeReferenceAudio({inputPath:input,workspace:root,onProgress:event=>progress.push(event)});
  assert.equal(result.source.durationSeconds,8);
  assert.ok(result.rhythm.estimatedTempoBpm===null||Math.abs(result.rhythm.estimatedTempoBpm-120)<=2);
  assert.equal(result.energy.progression.length,8);
  assert.ok(result.bass.lowBandEnergyRatio>0);
  assert.equal(result.melodicCharacteristics.analyzed,false);
  assert.match(result.timbre.instrumentation,/Not identified/);
  assert.ok(result.limitations.some(item=>/half-time\/double-time/.test(item)));
  assert.deepEqual(progress.map(event=>event.stage),['probe','probe','decode','decode']);
  assert.equal((await readdir(root)).filter(name=>name.startsWith('cinescore-reference-')).length,0);
});

test('enforces duration and size limits before decoding', { skip: !hasFfmpeg }, async t => {
  const root=await mkdtemp(path.join(tmpdir(),'cinescore-ref-limits-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const input=path.join(root,'pulse.wav');await writeFile(input,fixtureWav(2));
  await assert.rejects(analyzeReferenceAudio({inputPath:input,workspace:root,maxDurationSeconds:1}),/duration exceeds/);
  await assert.rejects(analyzeReferenceAudio({inputPath:input,workspace:root,maxInputBytes:32}),/input limit/);
});

test('honors an already-aborted task before probing', async () => {
  const controller=new AbortController();controller.abort(new Error('cancelled by supervisor'));
  await assert.rejects(analyzeReferenceAudio({inputPath:'/does/not/exist',signal:controller.signal}),/cancelled by supervisor/);
});
