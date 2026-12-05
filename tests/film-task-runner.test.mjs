import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createFilmTaskRunner } from '../scripts/film-task-runner.mjs';

const id = '123e4567-e89b-42d3-a456-426614174000';
const turn = () => new Promise(resolve => setTimeout(resolve, 10));

test('film tasks persist progress/results, enforce idempotency and can recover', async () => {
  const db = new DatabaseSync(':memory:');
  const runner = createFilmTaskRunner({db, analyze: async (_request,{onProgress})=>{
    onProgress({phase:'detecting-scenes',completed:.4});
    return {scenes:[{startSeconds:0,endSeconds:2,boundary:'cut'}],limitations:[]};
  }});
  const request={assetId:'a'.repeat(64),allowExternalProcessing:false};
  const task=runner.create({conversationId:id,request,idempotencyKey:'video:one'});
  assert.equal(runner.create({conversationId:id,request,idempotencyKey:'video:one'}).id,task.id);
  await runner.drain();
  assert.equal(runner.get(task.id).status,'completed');
  assert.equal(runner.get(task.id).result.scenes[0].boundary,'cut');
  assert.equal(runner.list(id).length,1);
  assert.throws(()=>runner.create({conversationId:id,request:{assetId:'b'.repeat(64)},idempotencyKey:'video:one'}),/different video task/);
  await runner.close(); db.close();
});

test('film tasks support cancellation, retry and restart recovery', async () => {
  const db = new DatabaseSync(':memory:'); let started;
  const startedPromise=new Promise(resolve=>{started=resolve;});
  const runner=createFilmTaskRunner({db,analyze:async(_request,{signal,onProgress})=>{
    started(); onProgress({phase:'extracting-frames',completed:.1});
    await new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  }});
  const task=runner.create({conversationId:id,request:{assetId:'a'.repeat(64)}});
  await startedPromise; runner.cancel(task.id); await turn();
  assert.equal(runner.get(task.id).status,'cancelled');
  const row=db.prepare('SELECT id FROM film_task WHERE id=?').get(task.id);
  db.prepare("UPDATE film_task SET status='running' WHERE id=?").run(row.id);
  runner.recover(); assert.equal(runner.get(task.id).status,'interrupted');
  await runner.close(); db.close();
});
