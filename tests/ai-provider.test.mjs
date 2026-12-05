import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCompositionProvider } from '../scripts/ai-provider.mjs';

const response=(data,status=200)=>({ok:status>=200&&status<300,status,text:async()=>JSON.stringify(data)});

test('keeps provider optional when no local adapter is configured', async()=>{
  const provider=await loadCompositionProvider({modulePath:'',apiKey:''});
  assert.equal(provider.id,'deterministic-cpu'); assert.equal(provider.configured,false);
  assert.equal(await provider.generateNotes({}),null);
});

test('adapts the official Z.ai OpenAI-compatible protocol into bounded symbolic tracks', async()=>{
  let call;
  const provider=await loadCompositionProvider({apiKey:'zai-private-test-key',model:'glm-test',fetchImpl:async(url,options)=>{call={url:String(url),options};return response({choices:[{message:{content:JSON.stringify({tracks:[{role:'motif',notes:[{pitch:64,start:1,duration:.25,velocity:.8}]}]})}}]});}});
  assert.equal(provider.configured,true);
  const tracks=await provider.generateNotes({brief:{title:'Test'},profile:{},seed:2,tracks:[]});
  assert.equal(call.url,'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(call.options.headers.Authorization,'Bearer zai-private-test-key');
  assert.equal(JSON.parse(call.options.body).model,'glm-test');
  assert.equal(tracks[0].notes[0].pitch,64);
  assert.doesNotMatch(JSON.stringify(tracks),/zai-private-test-key/);
});

test('supports Z.ai Anthropic Messages mode and rejects insecure custom endpoints', async()=>{
  let call;
  const provider=await loadCompositionProvider({protocol:'anthropic-messages',apiKey:'zai-anthropic-test-key',model:'glm-anthropic',fetchImpl:async(url,options)=>{call={url:String(url),options};return response({content:[{type:'text',text:'```json\n{"tracks":[]}\n```'}]});}});
  assert.deepEqual(await provider.generateNotes({brief:{},profile:{},seed:1,tracks:[]}),[]);
  assert.equal(call.url,'https://api.z.ai/api/anthropic/v1/messages');
  assert.equal(call.options.headers['x-api-key'],'zai-anthropic-test-key');
  await assert.rejects(loadCompositionProvider({apiKey:'zai-anthropic-test-key',model:'glm',protocol:'anthropic-messages',baseUrl:'http://127.0.0.1/api'}),/HTTPS/);
});

test('does not return provider response error details or parse unbounded track shapes', async()=>{
  const bad=await loadCompositionProvider({apiKey:'zai-private-test-key',model:'glm-test',fetchImpl:async()=>response({choices:[{message:{content:'please improvise'}}]})});
  await assert.rejects(bad.generateNotes({brief:{},profile:{},seed:1,tracks:[]}),/structured JSON/);
  const tooMany=await loadCompositionProvider({apiKey:'zai-private-test-key',model:'glm-test',fetchImpl:async()=>response({choices:[{message:{content:JSON.stringify({tracks:Array.from({length:17},()=>({notes:[]}))})}}]})});
  await assert.rejects(tooMany.generateNotes({brief:{},profile:{},seed:1,tracks:[]}),/at most 16/);
});
