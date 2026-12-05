import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renderPlanPreview } from '../scripts/music-preview-renderer.mjs';

test('built-in preview renderer writes bounded stereo PCM from editable notes', async () => {
  const dir=await mkdtemp(join(tmpdir(),'cinescore-preview-test-'));
  try {
    const path=join(dir,'score.wav');
    const result=await renderPlanPreview({brief:{duration:.1},tracks:[{role:'bass',instrument:'sawtooth',gain:.7,notes:[{pitch:36,start:0,duration:.1,velocity:.9}]}]},path,{sampleRate:8000});
    const bytes=await readFile(path);
    assert.equal(result.renderer,'built-in-symbolic-preview');assert.equal(bytes.toString('ascii',0,4),'RIFF');
    assert.equal(bytes.readUInt16LE(22),2);assert.equal(bytes.readUInt32LE(40),8000*0.1*4);
    assert.ok(bytes.subarray(44).some(value=>value!==0));
  } finally { await rm(dir,{recursive:true,force:true}); }
});

test('preview renderer rejects excessive duration and note count', async () => {
  await assert.rejects(renderPlanPreview({brief:{duration:601},tracks:[]},'/tmp/no.wav'),/at most 10 minutes/);
  const notes=Array.from({length:8193},()=>({pitch:60,start:0,duration:1,velocity:.5}));
  await assert.rejects(renderPlanPreview({brief:{duration:1},tracks:[{notes}]},'/tmp/no.wav'),/exceeds 8192 notes/);
});
