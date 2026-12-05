import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { loadFilmRenderer } from '../scripts/film-renderer.mjs';

test('loads an opt-in local renderer with configured catalogue paths and validates bounded WAV output',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'cinescore-renderer-'));
  try{
    const modulePath=join(directory,'renderer.mjs');
    await writeFile(modulePath,`export async function createRenderer(context){return {name:'Fixture renderer',async render(plan,options){if(context.sampleCatalogueRoot!==options.sampleCatalogueRoot)throw Error('catalogue path mismatch');const audio=Buffer.alloc(44);audio.write('RIFF',0);audio.write('WAVE',8);return {audio,durationSeconds:plan.brief.duration,sampleRate:24000,rms:.1,peak:.5,limitations:['deterministic renderer fixture']}}}}`);
    const renderer=await loadFilmRenderer({modulePath,cwd:directory,sampleCatalogueRoot:join(directory,'samples'),assetDirectory:join(directory,'assets')});
    const rendered=await renderer.render({brief:{duration:2}});
    assert.equal(renderer.name,'Fixture renderer');assert.equal(rendered.mimeType,'audio/wav');assert.equal(rendered.durationSeconds,2);assert.equal(rendered.audio.toString('ascii',0,4),'RIFF');
  }finally{await rm(directory,{recursive:true,force:true});}
});

test('leaves the renderer unset unless explicitly configured',async()=>{
  assert.equal(await loadFilmRenderer({modulePath:''}),null);
  await assert.rejects(()=>loadFilmRenderer({modulePath:'../not-installed.mjs',cwd:'/tmp'}));
});
