import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createTaskRunner } from '../scripts/task-runner.mjs';

const operation = { op:'add_cue', name:'Reveal', time:1 };
const proposal = { plan:{ brief:{ title:'Reveal' } }, operations:[operation] };
const waitFor = async (runner, id, status) => {
  for (let i=0; i<100; i++) {
    const task=runner.get(id);
    if (task.status===status) return task;
    await new Promise(resolve=>setTimeout(resolve,5));
  }
  assert.equal(runner.get(id).status,status);
};

test('persists generated proposals and requires explicit human review before applying once', async () => {
  const db=new DatabaseSync(':memory:'); let revision=12, applied=0;
  const runner=createTaskRunner({db,getRevision:()=>revision,generate:async()=>proposal,apply:async(_proposal,expected)=>{assert.equal(expected,12);applied++;revision++;return {revision};}});
  try {
    const task=runner.create({request:{brief:{duration:4}},provider:'deterministic-cpu',baseRevision:12,idempotencyKey:'local:prompt-1'});
    const duplicate=runner.create({request:{brief:{duration:4}},provider:'deterministic-cpu',baseRevision:12,idempotencyKey:'local:prompt-1'});
    assert.equal(duplicate.id,task.id);
    assert.throws(()=>runner.create({request:{brief:{duration:8}},provider:'deterministic-cpu',baseRevision:12,idempotencyKey:'local:prompt-1'}),/different task request/);
    await waitFor(runner,task.id,'review');
    assert.deepEqual(runner.get(task.id).proposal.operations,[operation]);
    await assert.rejects(runner.approve(task.id,{approved:false,revision:12}),/Human approval/);
    await assert.rejects(runner.approve(task.id,{approved:true,revision:11}),/match proposal revision/);
    const completed=await runner.approve(task.id,{approved:true,revision:12});
    assert.equal(completed.status,'applied'); assert.equal(completed.appliedRevision,13); assert.equal(applied,1);
    await assert.rejects(runner.approve(task.id,{approved:true,revision:13}),/not awaiting review/);
    assert.equal(runner.list().length,1);
  } finally {await runner.close();db.close();}
});

test('rejects stale proposals after an external arrangement revision change', async () => {
  const db=new DatabaseSync(':memory:'); let revision=4;
  const runner=createTaskRunner({db,getRevision:()=>revision,generate:async()=>proposal,apply:async()=>{throw new Error('must not apply');}});
  try {
    const task=runner.create({request:{brief:{duration:4}},baseRevision:4}); await waitFor(runner,task.id,'review');
    revision=5;
    await assert.rejects(runner.approve(task.id,{approved:true,revision:4}),/arrangement changed/);
    assert.equal(runner.get(task.id).status,'review');
  } finally {await runner.close();db.close();}
});

test('automatically recovers a running generation after restart without applying it', async () => {
  const db=new DatabaseSync(':memory:'); const stamp=new Date().toISOString();
  let runCount=0;
  const runner=createTaskRunner({db,getRevision:()=>3,generate:async()=>{runCount++;return proposal;},apply:async()=>({revision:4})});
  try {
    db.prepare(`INSERT INTO ai_composition_task(id,status,provider,request_json,base_revision,attempts,created_at,updated_at)
      VALUES ('00000000-0000-4000-8000-000000000001','running','zcode-ai','{"brief":{"duration":4}}',3,1,?,?)`).run(stamp,stamp);
    runner.recover();
    await waitFor(runner,'00000000-0000-4000-8000-000000000001','review');
    assert.equal(runCount,1);
    assert.equal(runner.get('00000000-0000-4000-8000-000000000001').attempts,2);
  } finally {await runner.close();db.close();}
});

test('bounds request size, identifiers, retries and persisted public error detail', async () => {
  const db=new DatabaseSync(':memory:'); let calls=0;
  const runner=createTaskRunner({db,getRevision:()=>0,retryDelayMs:0,maxAttempts:2,generate:async()=>{calls++;throw new Error('token=do-not-return');},apply:async()=>({revision:1})});
  try {
    assert.throws(()=>runner.create({request:{value:'x'.repeat(65*1024)},baseRevision:0}),/64 KiB/);
    assert.throws(()=>runner.create({request:{},baseRevision:0,idempotencyKey:'contains spaces'}),/idempotency key/);
    const task=runner.create({request:{brief:{duration:4}},baseRevision:0}); await waitFor(runner,task.id,'failed');
    assert.equal(calls,2); assert.equal(runner.get(task.id).error,'Composition provider failed. Check the local provider logs and retry.');
    assert.doesNotMatch(JSON.stringify(runner.get(task.id)),/do-not-return/);
  } finally {await runner.close();db.close();}
});

test('cancels a running generator and stores the cancelled state', async () => {
  const db=new DatabaseSync(':memory:');
  const runner=createTaskRunner({db,getRevision:()=>0,generate:(_request,{signal})=>new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true})),apply:async()=>({revision:1})});
  try {
    const task=runner.create({request:{brief:{duration:4}},baseRevision:0});
    await waitFor(runner,task.id,'running');
    runner.cancel(task.id);
    await waitFor(runner,task.id,'cancelled');
  } finally {await runner.close();db.close();}
});
