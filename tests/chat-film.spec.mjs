import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from '@playwright/test';
import { toneWav } from '../scripts/fixture.mjs';

function syntheticVideo(){
  const dir=mkdtempSync(join(tmpdir(),'cinescore-chat-film-')),path=join(dir,'known-cues.mp4');
  execFileSync(process.env.FFMPEG_PATH??'ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=red:s=320x180:r=24:d=1','-f','lavfi','-i','color=c=blue:s=320x180:r=24:d=1','-f','lavfi','-i','sine=frequency=220:sample_rate=16000:duration=2','-filter_complex','[0:v][1:v]concat=n=2:v=1:a=0[v]','-map','[v]','-map','2:a','-t','2','-pix_fmt','yuv420p','-c:v','libx264','-c:a','aac','-y',path],{stdio:'ignore'});
  return {dir,path,bytes:readFileSync(path)};
}

async function waitForTask(request,id){
  let task;
  await expect.poll(async()=>{task=await (await request.get(`/api/film/tasks/${id}`)).json();return task.status;},{timeout:30_000}).toBe('completed');
  return task;
}

test('Chat uploads a synthetic film scene, detects a cut, composes an editable cue, previews and applies it',async({request})=>{
  const fixture=syntheticVideo();
  try{
    const session=await (await request.get('/api/session')).json(),headers={Authorization:`Bearer ${session.token}`};
    if(process.env.CINESCORE_QA_SAMPLE_FIXTURE==='1'){
      const runtime=process.env.CINESCORE_QA_RUNTIME;
      await mkdir(join(runtime,'samples'),{recursive:true});
      await writeFile(join(runtime,'samples','cinematic low bass drums.wav'),toneWav(82,.8,.25,16000));
      const indexStart=await request.post('/api/intelligence/index',{headers,data:{full:true}});expect(indexStart.status()).toBe(202);
      await expect.poll(async()=> (await (await request.get(`/api/intelligence/jobs/${(await indexStart.json()).id}`)).json()).status,{timeout:10_000}).toBe('completed');
    }
    const conversationResponse=await request.post('/api/conversations',{headers,data:{title:'Known cuts'}});
    expect(conversationResponse.status()).toBe(201);const conversation=(await conversationResponse.json()).conversation;
    const upload=await request.post('/api/assets',{headers:{...headers,'Content-Type':'video/mp4','X-Filename':'known-cues.mp4'},data:fixture.bytes});
    expect(upload.status()).toBe(201);const asset=await upload.json();
    const referenceUpload=await request.post('/api/assets',{headers:{...headers,'Content-Type':'audio/wav','X-Filename':'reference-groove.wav'},data:toneWav(82,.8,.25,16000)});expect(referenceUpload.status()).toBe(201);const reference=await referenceUpload.json();
    const send=await request.post(`/api/conversations/${conversation.id}/messages`,{headers,data:{text:'Make a Tamil mass BGM with heavy bass and powerful drums',assetIds:[asset.id,reference.id],composer:'fixture-engine',allowExternalProcessing:false,idempotencyKey:'known-cue-task'}});
    expect(send.status()).toBe(202);const {task}=await send.json();let result=await waitForTask(request,task.id);
    expect(result.result.video.metadata.durationSeconds).toBeCloseTo(2,1);
    expect(result.result.video.scenes.length).toBeGreaterThanOrEqual(2);
    if(process.env.CINESCORE_QA_VISION_FIXTURE==='1'){
      expect(result.result.visual.status).toBe('available');
      expect(result.result.visual.provider).toBe('local');
      expect(result.result.cueSheet.cues.some(cue=>cue.source==='vision-observation')).toBeTruthy();
      expect(result.result.video.limitations.join(' ')).toMatch(/no dialogue|not separate|not interpreted/i);
    }else{
      expect(result.result.visual.status).toBe('unavailable');
      expect(result.result.cueSheet.cues.some(cue=>cue.source==='scene-boundary-heuristic')).toBeTruthy();
    }
    expect(result.result.composition.plan.tracks.length).toBeGreaterThan(0);
    expect(result.result.composition.provider).toBe('fixture-engine');
    if(process.env.CINESCORE_QA_SAMPLE_FIXTURE==='1')expect(result.result.composition.plan.tracks.some(track=>track.instrument==='sample'&&track.sampleMap?.length),'automatic registered sample mapping').toBeTruthy();
    expect(result.result.referenceAudioAnalysis[0].status).toBe('analyzed');
    expect(result.result.composition.plan.brief.description).toMatch(/do not reproduce its melody or recording/i);
    let mappedTrack=null;
    if(process.env.CINESCORE_QA_SAMPLE_FIXTURE==='1'){
      mappedTrack=result.result.sampleMappings.find(mapping=>mapping.recommendations.length>0);
      expect(mappedTrack,'indexed local sample recommendation').toBeTruthy();
      const recommendation=mappedTrack.recommendations[0];
      const mapped=await request.post(`/api/film/tasks/${task.id}/map-sample`,{headers,data:{trackId:mappedTrack.trackId,contentId:recommendation.contentId}});
      expect(mapped.ok()).toBeTruthy();result=(await mapped.json()).task;
      expect(result.result.composition.plan.tracks.find(track=>track.id===mappedTrack.trackId).sampleMap[0].asset).toMatch(/^[a-f0-9]{64}$/);
      expect(result.result.preview.renderer).toBe('Synthetic QA WAV renderer');
    }
    const wav=await request.get(`/api/film/tasks/${task.id}/preview.wav`);expect(wav.ok()).toBeTruthy();expect((await wav.body()).subarray(0,4).toString()).toBe('RIFF');
    const midi=await request.get(`/api/film/tasks/${task.id}/score.mid`);expect(midi.ok()).toBeTruthy();expect((await midi.body()).subarray(0,4).toString()).toBe('MThd');
    const correctedCues=result.result.cueSheet.cues.map((cue,index)=>({id:cue.id,start:cue.timeSeconds+(index===0?0.02:0),label:index===0?'Corrected scene opening':cue.title}));
    const cueSave=await request.post(`/api/film/tasks/${task.id}/cues`,{headers,data:{cues:correctedCues}});expect(cueSave.ok()).toBeTruthy();
    result=await (await request.get(`/api/film/tasks/${task.id}`)).json();expect(result.result.cueSheet.cues[0].title).toBe('Corrected scene opening');
    const applied=await request.post(`/api/film/tasks/${task.id}/apply`,{headers,data:{approved:true,revision:result.result.baseRevision}});
    expect(applied.ok()).toBeTruthy();const appliedResult=await applied.json();expect(appliedResult.project.project.video.asset).toBe(asset.id);
    if(mappedTrack)expect(appliedResult.project.project.tracks.find(track=>track.id===mappedTrack.trackId).sampleMap).toHaveLength(1);
    const mp3=await request.post(`/api/film/tasks/${task.id}/export`,{headers,data:{format:'mp3'}});expect(mp3.ok()).toBeTruthy();expect((await mp3.body()).length).toBeGreaterThan(256);
    const scoredVideo=await request.post(`/api/film/tasks/${task.id}/export`,{headers,data:{format:'mp4'}});expect(scoredVideo.ok()).toBeTruthy();expect((await scoredVideo.body()).subarray(4,8).toString()).toBe('ftyp');
    const stems=await request.post(`/api/film/tasks/${task.id}/export`,{headers,data:{format:'stems'}});expect(stems.ok()).toBeTruthy();expect((await stems.body()).subarray(0,2).toString()).toBe('PK');
    const loaded=await (await request.get(`/api/conversations/${conversation.id}`)).json();
    expect(loaded.messages.some(message=>message.role==='assistant'&&message.artifact?.audioUrl)).toBeTruthy();
    expect(loaded.conversation.projectId).toBeTruthy();
    const beforeNotes=result.result.composition.plan.tracks.find(track=>track.role==='motif').notes;
    const revisionResponse=await request.post(`/api/conversations/${conversation.id}/messages`,{headers,data:{text:'Keep the melody but add thavil and parai percussion at 1 second',idempotencyKey:'targeted-revision-1'}});
    expect(revisionResponse.status()).toBe(202);const revisionTask=(await revisionResponse.json()).task;
    const revised=await waitForTask(request,revisionTask.id);
    expect(revised.result.video.scenes).toEqual(result.result.video.scenes);
    expect(revised.result.composition.plan.tracks.find(track=>track.role==='motif').notes).toEqual(beforeNotes);
    expect(revised.result.changeSet.preservedTrackIds).toContain(result.result.composition.plan.tracks.find(track=>track.role==='motif').id);
    expect(revised.result.artifact.alternatives).toHaveLength(2);
    expect(revised.result.composition.operations.some(operation=>operation.track===result.result.composition.plan.tracks.find(track=>track.role==='motif').id)).toBeFalsy();
    const revisionApply=await request.post(`/api/film/tasks/${revisionTask.id}/apply`,{headers,data:{approved:true,revision:revised.result.baseRevision}});
    expect(revisionApply.ok()).toBeTruthy();
  } finally {rmSync(fixture.dir,{recursive:true,force:true});}
});

test('Chat accepts a text-only BGM brief and exposes a reviewable generated MIDI preview',async({request})=>{
  const session=await (await request.get('/api/session')).json(),headers={Authorization:`Bearer ${session.token}`};
  const conversation=(await (await request.post('/api/conversations',{headers,data:{}})).json()).conversation;
  const send=await request.post(`/api/conversations/${conversation.id}/messages`,{headers,data:{text:'A restrained villain reveal with a heavy bass pulse',duration:3,idempotencyKey:'chat-text-only'}});
  expect(send.status()).toBe(202);const {task}=await send.json();
  await expect.poll(async()=> (await (await request.get(`/api/ai/tasks/${task.id}`)).json()).status).toBe('review');
  const chat=await (await request.get(`/api/conversations/${conversation.id}`)).json();
  const artifact=chat.messages.find(message=>message.role==='assistant')?.artifact;
  expect(artifact?.audioUrl).toContain('/preview.wav');
  const preview=await request.get(artifact.audioUrl);expect(preview.ok()).toBeTruthy();expect((await preview.body()).subarray(0,4).toString()).toBe('RIFF');
  const approved=await request.post(`/api/ai/tasks/${task.id}/approve`,{headers,data:{approved:true,revision:task.baseRevision}});
  expect(approved.ok()).toBeTruthy();
});
