import assert from 'node:assert/strict';
import test from 'node:test';
import { createZip } from '../scripts/zip-store.mjs';

test('creates a deterministic stored ZIP for rendered audio stems',()=>{
  const first=createZip([{name:'01-bass.wav',data:Buffer.from('RIFF')}]);
  assert.equal(first.toString('ascii',0,4),'PK\u0003\u0004');
  assert.equal(first.toString('ascii',first.length-22,first.length-18),'PK\u0005\u0006');
  assert.deepEqual(first,createZip([{name:'01-bass.wav',data:Buffer.from('RIFF')}]));
});

test('rejects archive traversal and excessive entry counts',()=>{
  assert.throws(()=>createZip([{name:'../scene.wav',data:Buffer.alloc(0)}]),/entry name/);
  assert.throws(()=>createZip(Array.from({length:129},(_,index)=>({name:`${index}.wav`,data:[]}))),/1–128/);
});
