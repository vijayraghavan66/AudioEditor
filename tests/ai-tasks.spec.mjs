import { expect, test } from '@playwright/test';

async function sessionToken(request) {
  const response=await request.get('/api/session');
  expect(response.ok()).toBeTruthy();
  return (await response.json()).token;
}

test('supervised AI task proposes revision-safe edits and applies only after human approval', async ({request}) => {
  const provider=await request.get('/api/ai/provider');
  expect(provider.ok()).toBeTruthy();
  const providerInfo=await provider.json();
  expect(providerInfo.defaultProvider).toBe('deterministic-cpu');
  expect(providerInfo.zcodeAi.configured).toBe(false);
  expect(providerInfo.engines.some(engine=>engine.id==='fixture-engine'&&engine.configured)).toBeTruthy();
  expect(JSON.stringify(providerInfo)).not.toMatch(/api.?key|token|secret/i);

  const unauthorized=await request.post('/api/ai/tasks',{data:{brief:{duration:4}}});
  expect(unauthorized.status()).toBe(401);
  const token=await sessionToken(request), headers={Authorization:`Bearer ${token}`};
  const before=await (await request.get('/api/project')).json();
  const unavailable=await request.post('/api/ai/tasks',{headers,data:{provider:'zcode-ai',brief:{duration:4}}});
  expect(unavailable.status()).toBe(503);

  const key='qa:supervised-task:1';
  const create=await request.post('/api/ai/tasks',{headers,data:{provider:'deterministic-cpu',brief:{title:'QA reveal',duration:4,bpm:96,key:'D',scale:'phrygian'},seed:17,idempotencyKey:key}});
  expect(create.status()).toBe(202);
  const initial=await create.json();
  expect(initial.status).toBe('queued');
  expect(initial.baseRevision).toBe(before.revision);
  const duplicate=await request.post('/api/ai/tasks',{headers,data:{provider:'deterministic-cpu',brief:{title:'QA reveal',duration:4,bpm:96,key:'D',scale:'phrygian'},seed:17,idempotencyKey:key}});
  expect((await duplicate.json()).id).toBe(initial.id);

  await expect.poll(async()=>{
    const response=await request.get(`/api/ai/tasks/${initial.id}`);
    return (await response.json()).status;
  }).toBe('review');
  const review=await (await request.get(`/api/ai/tasks/${initial.id}`)).json();
  expect(review.proposal.operations.length).toBeGreaterThan(0);
  expect(review.proposal.plan.brief.title).toBe('QA reveal');
  const denied=await request.post(`/api/ai/tasks/${initial.id}/approve`,{headers,data:{approved:false,revision:before.revision}});
  expect(denied.status()).toBe(422);
  const applied=await request.post(`/api/ai/tasks/${initial.id}/approve`,{headers,data:{approved:true,revision:before.revision}});
  expect(applied.ok()).toBeTruthy();
  const result=await applied.json();
  expect(result.status).toBe('applied');
  expect(result.appliedRevision).toBe(before.revision+1);
  expect((await (await request.get('/api/project')).json()).revision).toBe(before.revision+1);
});

test('runs an external symbolic engine through its isolated adapter and keeps output review-only', async ({request}) => {
  const before=await (await request.get('/api/project')).json();
  const token=await sessionToken(request), headers={Authorization:`Bearer ${token}`};
  const response=await request.post('/api/ai/tasks',{headers,data:{provider:'fixture-engine',brief:{title:'Adapter QA',duration:4,bpm:96},seed:9}});
  expect(response.status()).toBe(202);
  const task=await response.json();
  await expect.poll(async()=> (await (await request.get(`/api/ai/tasks/${task.id}`)).json()).status).toBe('review');
  const proposal=await (await request.get(`/api/ai/tasks/${task.id}`)).json();
  expect(proposal.provider).toBe('fixture-engine');
  expect(proposal.proposal.plan.tracks.find(track=>track.role==='motif').notes.some(note=>note.pitch===67)).toBeTruthy();
  expect((await (await request.get('/api/project')).json()).revision).toBe(before.revision);
});

test('runs a configured local CLI through a supervised task and keeps the score review-only', async ({request}) => {
  const provider=await (await request.get('/api/ai/provider')).json();
  expect(provider.engines.some(engine=>engine.id==='fixture-cli'&&engine.configured)).toBeTruthy();
  const before=await (await request.get('/api/project')).json();
  const token=await sessionToken(request), headers={Authorization:`Bearer ${token}`};
  const response=await request.post('/api/ai/tasks',{headers,data:{provider:'fixture-cli',brief:{title:'CLI Adapter QA',duration:4,bpm:96},seed:9}});
  expect(response.status()).toBe(202);
  const task=await response.json();
  await expect.poll(async()=> (await (await request.get(`/api/ai/tasks/${task.id}`)).json()).status).toBe('review');
  const proposal=await (await request.get(`/api/ai/tasks/${task.id}`)).json();
  expect(proposal.provider).toBe('fixture-cli');
  expect(proposal.proposal.plan.tracks.find(track=>track.role==='motif').notes.some(note=>note.pitch===69)).toBeTruthy();
  expect((await (await request.get('/api/project')).json()).revision).toBe(before.revision);
});

test('rejects a supervised proposal if the project changed while it was being reviewed', async ({request}) => {
  const token=await sessionToken(request), headers={Authorization:`Bearer ${token}`};
  const before=await (await request.get('/api/project')).json();
  const create=await request.post('/api/ai/tasks',{headers,data:{brief:{title:'Stale QA cue',duration:4}}});
  expect(create.status()).toBe(202);
  const task=await create.json();
  expect(task.baseRevision).toBe(before.revision);
  await expect.poll(async()=> (await (await request.get(`/api/ai/tasks/${task.id}`)).json()).status).toBe('review');
  const state=await (await request.get('/api/project')).json();
  const changed={...state.project,name:'Human edit during AI review'};
  const update=await request.put('/api/project',{headers,data:{revision:state.revision,project:changed,label:'Human edit during AI review'}});
  expect(update.ok()).toBeTruthy();
  const approval=await request.post(`/api/ai/tasks/${task.id}/approve`,{headers,data:{approved:true,revision:task.baseRevision}});
  expect(approval.status()).toBe(409);
  expect((await (await request.get(`/api/ai/tasks/${task.id}`)).json()).status).toBe('review');
});
