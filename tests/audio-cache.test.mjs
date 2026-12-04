import test from 'node:test';
import assert from 'node:assert/strict';
import {AudioDecodeCache} from '../public/audio-cache.js';

function fixture({maxBytes=1024, concurrency=2}={}) {
  const counts={fetch:0,decode:0,active:0,maxActive:0};
  const cache=new AudioDecodeCache({maxBytes,concurrency,fetcher:async url=>{counts.fetch++;return {ok:true,arrayBuffer:async()=>new ArrayBuffer(8)};}});
  const context=(sampleRate=48000, delay=0)=>({sampleRate,async decodeAudioData(){counts.decode++;counts.active++;counts.maxActive=Math.max(counts.maxActive,counts.active);await new Promise(r=>setTimeout(r,delay));counts.active--;return {numberOfChannels:2,length:16,sampleRate};}});
  return {cache,counts,context};
}

test('shares concurrent decodes by asset and sample rate',async()=>{
  const {cache,counts,context}=fixture(); const c=context(48000,10);
  const [a,b]=await Promise.all([cache.decode('same',c),cache.decode('same',c)]);
  assert.equal(a,b); assert.equal(counts.fetch,1); assert.equal(counts.decode,1);
  await cache.decode('same',context(44100)); assert.equal(counts.decode,2);
});

test('bounds decode concurrency and retained PCM bytes',async()=>{
  const {cache,counts,context}=fixture({maxBytes:256,concurrency:2}); const c=context(48000,10);
  await Promise.all(['a','b','c','d'].map(id=>cache.decode(id,c)));
  assert.equal(counts.maxActive,2); assert.ok(cache.retainedBytes<=256);
});

test('failed decodes retry and invalidation drops repaired media',async()=>{
  let fail=true, calls=0;
  const cache=new AudioDecodeCache({fetcher:async()=>{calls++;return {ok:!fail,arrayBuffer:async()=>new ArrayBuffer(1)};}});
  const context={sampleRate:48000,decodeAudioData:async()=>({numberOfChannels:1,length:4})};
  await assert.rejects(cache.decode('repair',context)); fail=false;
  await cache.decode('repair',context); assert.equal(calls,2);
  cache.invalidate('repair'); await cache.decode('repair',context); assert.equal(calls,3);
  assert.equal(cache.retainedBytes,16);
});
