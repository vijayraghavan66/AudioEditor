import assert from 'node:assert/strict';
import test from 'node:test';
import { createCompositionPlan } from '../scripts/intelligence/music-director.mjs';
import { createFilmProductionPipeline } from '../scripts/intelligence/film-production-pipeline.mjs';

const brief={title:'Synthetic reveal',description:'A low bass entrance with percussion hits',duration:6,bpm:96,key:'D',scale:'phrygian',cuePoints:[{name:'Reveal',time:3}]};
const localPlan=async(request,options)=>createCompositionPlan(request,options);

test('selects an injected deterministic symbolic provider and returns editable MIDI without a renderer',async()=>{
  let called=0;
  const pipeline=createFilmProductionPipeline({providers:{'cpu-fixture':{
    name:'CPU fixture',capabilities:['compose','symbolic-notes'],
    async generateNotes(){called++;return [{role:'pulse',name:'Fixture bass',instrument:'sawtooth',notes:[{pitch:38,start:3,duration:.5,velocity:.9}]}];},
  }},defaultProviderId:'cpu-fixture',planBuilder:localPlan});
  const output=await pipeline.compose({brief,seed:17});
  assert.equal(called,1);
  assert.equal(output.providerId,'cpu-fixture');
  assert.equal(output.rendererId,null);
  assert.equal(output.render,null);
  assert.equal(output.plan.tracks.find(track=>track.role==='pulse').notes[0].pitch,38);
  assert.equal(Buffer.from(output.midi).toString('ascii',0,4),'MThd');
});

test('keeps composition and rendering adapters independent and applies local sample zones',async()=>{
  const asset='a'.repeat(64);
  const events=[];
  const pipeline=createFilmProductionPipeline({providers:{'beatflow-skill':{
    name:'BeatFlow adapter',capabilities:['symbolic-notes'],
    async generateNotes(){return [{role:'motif',name:'Provider melody',notes:[{pitch:62,start:1,duration:.5,velocity:.7}]}];},
  }},renderers:{muser:{name:'Muser render adapter',async render(plan,{providerId}){
    assert.equal(providerId,'beatflow-skill');
    assert.ok(plan.tracks.some(track=>track.instrument==='sample'));
    return {mimeType:'audio/wav',audio:Buffer.from('RIFFsynthetic-wav')};
  }}},defaultProviderId:'beatflow-skill',defaultRendererId:'muser',planBuilder:localPlan,
  sampleResolver:async plan=>[{trackId:plan.tracks.find(track=>track.role==='pulse').id,zone:{asset,pitch:38,lowPitch:24,highPitch:54,velocityLow:0,velocityHigh:1}}]});
  const output=await pipeline.compose({brief,onProgress:event=>events.push(event.stage)});
  const pulse=output.plan.tracks.find(track=>track.role==='pulse');
  assert.equal(pulse.instrument,'sample');
  assert.equal(pulse.sampleMap[0].asset,asset);
  assert.equal(output.rendererId,'muser');
  assert.equal(output.render.audio.toString(),'RIFFsynthetic-wav');
  assert.deepEqual(events,['composition','sample-mapping','rendering','ready']);
});

test('rejects unknown providers, invalid mappings and missing renderer explicitly',async()=>{
  const pipeline=createFilmProductionPipeline({providers:{'cpu-fixture':{capabilities:['compose'],compose:({brief})=>createCompositionPlan(brief,{profileId:'cinematic-reveal'})}},planBuilder:localPlan});
  await assert.rejects(pipeline.compose({brief,providerId:'missing'}),/not configured/);
  const badMappings=createFilmProductionPipeline({providers:{'cpu-fixture':{capabilities:['compose'],compose:({brief})=>createCompositionPlan(brief,{profileId:'cinematic-reveal'})}},defaultProviderId:'cpu-fixture',sampleResolver:async plan=>[{trackId:plan.tracks[0].id,zone:{asset:'../unsafe',pitch:60}}]});
  await assert.rejects(badMappings.compose({brief}),/invalid registered asset zone/);
  await assert.rejects(pipeline.compose({brief,rendererId:'missing'}),/not configured/);
});

test('propagates renderer failures and cancellation without returning a partial success',async()=>{
  const failure=createFilmProductionPipeline({providers:{'cpu-fixture':{compose:({brief})=>createCompositionPlan(brief,{profileId:'cinematic-reveal'})}},defaultProviderId:'cpu-fixture',renderers:{broken:{async render(){throw new Error('offline renderer');}}}});
  await assert.rejects(failure.compose({brief,rendererId:'broken'}),/offline renderer/);
  const controller=new AbortController();
  const cancelled=createFilmProductionPipeline({providers:{'cpu-fixture':{async compose({brief,signal}){controller.abort(new Error('cancelled by user'));assert.equal(signal,controller.signal);return createCompositionPlan(brief,{profileId:'cinematic-reveal'});}}},defaultProviderId:'cpu-fixture'});
  await assert.rejects(cancelled.compose({brief,signal:controller.signal}),/cancelled by user/);
});
