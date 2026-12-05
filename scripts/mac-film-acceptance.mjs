import { readFile, mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { extname, basename, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chromium } from 'playwright-core';
import { chromiumLaunchOptions } from './chromium-launch.mjs';

const base=(process.env.CINESCORE_ACCEPTANCE_BASE_URL??'http://127.0.0.1:4317').replace(/\/$/,'');
const videoPath=process.env.CINESCORE_ACCEPTANCE_VIDEO;
const referencePath=process.env.CINESCORE_ACCEPTANCE_REFERENCE_AUDIO;
const composer=process.env.CINESCORE_FILM_COMPOSER;
const allowExternal=process.env.CINESCORE_ACCEPTANCE_ALLOW_EXTERNAL==='1';
if(!videoPath||!composer)throw new Error('Set CINESCORE_ACCEPTANCE_VIDEO to an authorized scene and CINESCORE_FILM_COMPOSER to the local engine ID to evaluate.');
if(process.env.CINESCORE_VISION_PROVIDER==null||!process.env.CINESCORE_VISION_MODEL)throw new Error('Configure the vision provider and model first; this acceptance requires genuine visual inference.');
const outputDir=process.env.CINESCORE_ACCEPTANCE_OUTPUT_DIR?resolve(process.env.CINESCORE_ACCEPTANCE_OUTPUT_DIR):await mkdtemp(join(tmpdir(),'cinescore-mac-acceptance-'));
await mkdir(outputDir,{recursive:true,mode:0o700});
let browser;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
async function api(path,{method='GET',token,body,headers={},raw}={}){
  const response=await fetch(`${base}/api/${path}`,{method,headers:{...(token?{Authorization:`Bearer ${token}`}:{}) ,...headers},...(body!==undefined?{body:JSON.stringify(body)}:{}),...(raw!==undefined?{body:raw}:{})});
  if(!response.ok){const message=await response.text();throw new Error(`${method} ${path} returned ${response.status}: ${message.slice(0,500)}`);}
  return response;
}
async function upload(path,token,kind){const bytes=await readFile(path);const name=basename(path),extension=extname(path).toLowerCase();const mime=kind==='video'?({'.mp4':'video/mp4','.mov':'video/quicktime','.m4v':'video/x-m4v','.webm':'video/webm','.mkv':'video/x-matroska'}[extension]??'application/octet-stream'):({'.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4','.flac':'audio/flac','.ogg':'audio/ogg','.aiff':'audio/aiff'}[extension]??'application/octet-stream');
  const response=await api('assets',{method:'POST',token,headers:{'Content-Type':mime,'X-Filename':encodeURIComponent(name)},raw:bytes});return response.json();}
async function waitTask(id,token){let previous='';for(let attempt=0;attempt<360;attempt++){const task=await(await api(`film/tasks/${id}`,{token})).json();const progress=task.progress?.completed;const key=`${task.status}:${task.phase}:${progress}`;if(key!==previous){console.log(`Task ${task.status} · ${task.phase} · ${Number.isFinite(progress)?`${Math.round(progress*100)}%`:''}`);previous=key;}if(task.status==='completed')return task;if(['failed','cancelled','interrupted'].includes(task.status))throw new Error(`Film task ended as ${task.status}: ${task.error??''}`);await new Promise(resolve=>setTimeout(resolve,1000));}throw new Error('Film task exceeded six minutes.');}
function probe(path){const result=spawnSync(process.env.FFPROBE_PATH??'ffprobe',['-v','error','-show_entries','stream=codec_type,codec_name','-show_entries','format=duration','-of','json',path],{encoding:'utf8',timeout:30_000});if(result.status!==0)throw new Error(`ffprobe could not verify ${basename(path)}`);return JSON.parse(result.stdout);}
try{
  const session=await(await api('session')).json(),token=session.token;
  const conversation=(await(await api('conversations',{method:'POST',token,body:{title:'Mac film scoring acceptance'}})).json()).conversation;
  const video=await upload(videoPath,token,'video'),attachments=[video.id];
  if(referencePath){const reference=await upload(referencePath,token,'audio');attachments.push(reference.id);}
  const allowExternalProcessing=allowExternal;
  const sent=await(await api(`conversations/${conversation.id}/messages`,{method:'POST',token,body:{text:'Create an original cinematic Tamil mass score. Keep a strong groove and align major hits to the visible action.',assetIds:attachments,composer,allowExternalProcessing}})).json();
  let task=await waitTask(sent.task.id,token),result=task.result;
  if(result.visual?.status!=='available'||String(result.visual.model??'').toLowerCase().includes('fixture'))throw new Error('Genuine vision was not verified; task has no available non-fixture visual observations.');
  if(result.composition?.provider!==composer)throw new Error(`Configured composer was not used (reported ${result.composition?.provider??'none'}).`);
  if(referencePath&&result.referenceAudioAnalysis?.[0]?.status!=='analyzed')throw new Error('Reference audio analysis did not complete.');
  const mapping=result.sampleMappings?.find(item=>item.recommendations?.some(candidate=>candidate.assetId||candidate.catalogueId));
  if(!mapping)throw new Error('No compatible local sample candidate was found. Index the configured sample catalogue first.');
  const sample=mapping.recommendations.find(candidate=>candidate.assetId||candidate.catalogueId);
  const mapResponse=await api(`film/tasks/${task.id}/map-sample`,{method:'POST',token,body:{trackId:mapping.trackId,contentId:sample.contentId}});task=(await mapResponse.json()).task;result=task.result;
  const preview=Buffer.from(await(await api(`film/tasks/${task.id}/preview.wav`)).arrayBuffer());if(preview.toString('ascii',0,4)!=='RIFF')throw new Error('Score preview is not a WAV stream.');
  const videoUrl=`${base}/api/assets/${encodeURIComponent(video.id)}`,audioUrl=`${base}/api/film/tasks/${task.id}/preview.wav`;
  browser=await chromium.launch({...chromiumLaunchOptions(),headless:true,timeout:20_000});
  const page=await browser.newPage();await page.goto(base,{waitUntil:'domcontentloaded'});
  const playback=await page.evaluate(async({videoUrl,audioUrl})=>{
    const video=document.createElement('video'),audio=document.createElement('audio');video.src=videoUrl;audio.src=audioUrl;video.muted=true;video.preload='auto';audio.preload='auto';document.body.append(video,audio);
    await Promise.all([new Promise((resolve,reject)=>{video.onloadedmetadata=resolve;video.onerror=()=>reject(Error('Video decode failed'));video.load();}),new Promise((resolve,reject)=>{audio.onloadedmetadata=resolve;audio.onerror=()=>reject(Error('Audio decode failed'));audio.load();})]);
    video.currentTime=.25;audio.currentTime=.25;await Promise.all([video.play(),audio.play()]);await new Promise(resolve=>setTimeout(resolve,500));const result={videoTime:video.currentTime,audioTime:audio.currentTime,videoDuration:video.duration,audioDuration:audio.duration};video.pause();audio.pause();return result;
  },{videoUrl,audioUrl});
  if(Math.abs(playback.videoTime-playback.audioTime)>.4)throw new Error('Browser video/audio preview clocks drifted by more than 400 ms.');
  const before=hash(preview);
  const revisedResponse=await(await api(`conversations/${conversation.id}/messages`,{method:'POST',token,body:{text:'Keep the melody and bassline; make the drums more powerful around the biggest reveal.'}})).json();
  const revisedTask=await waitTask(revisedResponse.task.id,token),revisedWav=Buffer.from(await(await api(`film/tasks/${revisedTask.id}/preview.wav`)).arrayBuffer());
  if(hash(revisedWav)===before)throw new Error('Targeted revision did not produce a distinct audio preview.');
  const mp3=Buffer.from(await(await api(`film/tasks/${task.id}/export`,{method:'POST',token,body:{format:'mp3'}})).arrayBuffer());
  const mp4=Buffer.from(await(await api(`film/tasks/${task.id}/export`,{method:'POST',token,body:{format:'mp4'}})).arrayBuffer());
  const mp3Path=join(outputDir,'score.mp3'),mp4Path=join(outputDir,'scored-video.mp4');await writeFile(mp3Path,mp3);await writeFile(mp4Path,mp4);
  const mp3Streams=probe(mp3Path).streams,mp4Streams=probe(mp4Path).streams;
  if(!mp3Streams.some(stream=>stream.codec_type==='audio')||!mp4Streams.some(stream=>stream.codec_type==='video')||!mp4Streams.some(stream=>stream.codec_type==='audio'))throw new Error('Exported MP3 or scored MP4 is missing expected media streams.');
  console.log(JSON.stringify({status:'passed',conversationId:conversation.id,taskId:task.id,composer:result.composition.provider,vision:{provider:result.visual.provider,model:result.visual.model,observations:result.visual.observations.length},referenceAudio:referencePath?result.referenceAudioAnalysis[0].status:'not supplied',mappedTrack:mapping.trackName,playback,revisionAudioChanged:true,mp3:mp3Path,scoredVideo:mp4Path,sourceVideoPreserved:true,limitations:['Browser playback-clock verification does not prove speaker output or subjective audio quality.','Vision and composition quality still require listening and visual review by the user.']},null,2));
}finally{await browser?.close();}
