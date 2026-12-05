import { parseEbuR128 } from './public/loudness.js';
import { createPictureProxyStore } from './picture-proxy.mjs';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { constants, createReadStream, mkdirSync, readFileSync } from 'node:fs';
import { link, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { createSampleCatalogue } from './sample-catalogue.mjs';
import { createIntelligenceService } from './scripts/intelligence/service.mjs';
import { planMidiImport } from './scripts/intelligence/midi-import.mjs';
import { loadCompositionProvider } from './scripts/ai-provider.mjs';
import { loadCompositionEngineModules, publicCompositionEngines } from './scripts/composition-engines.mjs';
import { createTaskRunner } from './scripts/task-runner.mjs';
import { compositionCueId, createCompositionPlan, PRODUCTION_PROFILES } from './scripts/intelligence/music-director.mjs';
import { analyzeVideo, analyzeExtractedAudio } from './scripts/intelligence/video-analysis.mjs';
import { createFilmCueSheet } from './scripts/intelligence/film-cue-sheet.mjs';
import { filmPlanDiffOperations, reviseFilmComposition } from './scripts/intelligence/film-revision.mjs';
import { recommendTrackSampleMappings } from './scripts/intelligence/track-sample-mapping.mjs';
import { createFilmTaskRunner } from './scripts/film-task-runner.mjs';
import { createChatStore } from './scripts/chat-store.mjs';
import { createVisionProvider } from './scripts/vision-provider.mjs';
import { renderPlanPreview } from './scripts/music-preview-renderer.mjs';
import { createFilmProductionPipeline } from './scripts/intelligence/film-production-pipeline.mjs';
import { analyzeReferenceAudio } from './scripts/intelligence/reference-audio.mjs';
import { loadFilmRenderer } from './scripts/film-renderer.mjs';
import { createZip } from './scripts/zip-store.mjs';
import { writeMidi } from './public/formats.js';
import { runTool } from './scripts/control.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = resolve(root, 'public');
const runtimeDir = resolve(root, '.runtime');
const assetDir = resolve(runtimeDir, 'assets');
const token = randomBytes(32).toString('hex');
const authorization = Buffer.from(`Bearer ${token}`);
const assetId = /^[a-f0-9]{64}$/;
const projectLimit = 8 * 1024 * 1024;
const assetLimit = 512 * 1024 * 1024;
const storageDenied = error => ['EACCES', 'EPERM', 'EROFS'].includes(error.code);
const deliveryTimeout = 120_000;
const deliverySlots = 2;
const getPictureProxy = createPictureProxyStore(resolve(runtimeDir, 'picture-proxies'));

mkdirSync(assetDir, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(resolve(runtimeDir, 'studio.sqlite'));
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS project (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    revision INTEGER NOT NULL,
    json TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS activity (
    revision INTEGER PRIMARY KEY,
    label TEXT NOT NULL,
    actor TEXT NOT NULL,
    time TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS project_history (
    revision INTEGER PRIMARY KEY,
    json TEXT NOT NULL,
    label TEXT NOT NULL,
    actor TEXT NOT NULL,
    time TEXT
  );
  CREATE TABLE IF NOT EXISTS project_shelf (
    name TEXT PRIMARY KEY COLLATE NOCASE,
    revision INTEGER NOT NULL REFERENCES project_history(revision)
  );
  CREATE TABLE IF NOT EXISTS project_workspace (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    revision INTEGER NOT NULL,
    json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS workspace_state (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    active_id TEXT NOT NULL,
    global_revision INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    size INTEGER NOT NULL,
    type TEXT NOT NULL
  );
`);

const getProject = db.prepare('SELECT revision, json FROM project WHERE singleton = 1');
const getWorkspaceState = db.prepare('SELECT active_id, global_revision FROM workspace_state WHERE singleton = 1');
const getWorkspaceProject = db.prepare('SELECT id, name, revision, json, updated_at FROM project_workspace WHERE id = ?');
const getActivity = db.prepare('SELECT revision, label, actor, time FROM activity ORDER BY revision DESC LIMIT 100');
const getAsset = db.prepare('SELECT id, name, size, type FROM assets WHERE id = ?');
const getAssets = db.prepare('SELECT id, name, size, type FROM assets ORDER BY rowid');
const insertAsset = db.prepare('INSERT OR IGNORE INTO assets (id, name, size, type) VALUES (?, ?, ?, ?)');
const chatStore = createChatStore(db);
const sampleCatalogue = createSampleCatalogue({
  root: process.env.SAMPLE_CATALOGUE_ROOT ?? resolve(root, 'samples'),
  assetDir,
  registerAsset: asset => { insertAsset.run(asset.id, asset.name, asset.size, asset.type); return getAsset.get(asset.id); },
});
const intelligence = createIntelligenceService({ root: process.env.SAMPLE_CATALOGUE_ROOT ?? resolve(root, 'samples') });
let compositionProvider;
try { compositionProvider = await loadCompositionProvider(); }
catch (error) {
  console.error(`Configured CineScore provider could not be loaded (${error?.name ?? 'Error'}).`);
  compositionProvider = { id:'unavailable', configured:false, generateNotes:async () => null };
}
let localCompositionEngines = new Map();
try { localCompositionEngines = await loadCompositionEngineModules(); }
catch (error) { console.error(`Configured local composition engines could not be loaded (${error?.name ?? 'Error'}).`); }
let filmRenderer=null;
try{filmRenderer=await loadFilmRenderer({cwd:root,assetDirectory:assetDir});}
catch(error){console.error(`Configured local film renderer could not be loaded (${error?.name??'Error'}).`);}
let visionProvider;
try { visionProvider = createVisionProvider(); }
catch (error) {
  console.error(`Configured vision provider could not be loaded (${error?.name ?? 'Error'}).`);
  visionProvider = createVisionProvider({provider:undefined,endpoint:undefined,model:undefined,apiKey:undefined});
}
function filmProviders({ allowExternalProcessing = false } = {}) {
  const providers = {
    'deterministic-cpu': {
      name: 'CineScore planner', capabilities: ['compose'],
      compose: ({ brief, profileId, profile, seed, sampleLimit, signal, onProgress }) => createCompositionPlan(brief, {
        profileId, profile, seed, sampleLimit, signal,
        sampleSearch: async ({ query, limit }) => intelligence.search({ text:query, profileId, context:'composition', limit }),
      }),
    },
  };
  for (const [id, engine] of localCompositionEngines) if (engine?.configured) providers[id] = engine;
  if (allowExternalProcessing && compositionProvider.configured) providers['zcode-ai'] = compositionProvider;
  return providers;
}
function createFilmPipeline(options) {
  return createFilmProductionPipeline({
    providers:filmProviders(options),
    renderers:filmRenderer?{'local-production':filmRenderer}:{},
    defaultRendererId:filmRenderer?'local-production':null,
    sampleResolver:async(plan,{onProgress}={})=>resolveSampleZones(plan,{onProgress}),
  });
}
async function renderFilmPlan(plan,outputPath,{signal,onProgress}={}){
  if(!filmRenderer)return renderPlanPreview(plan,outputPath,{signal});
  const rendered=await filmRenderer.render(plan,{signal,onProgress});
  await writeFile(outputPath,rendered.audio,{mode:0o600});
  return {sizeBytes:rendered.audio.byteLength,durationSeconds:rendered.durationSeconds??plan.brief.duration,sampleRate:rendered.sampleRate??null,rms:rendered.rms??null,peak:rendered.peak??null,renderer:rendered.renderer,limitations:rendered.limitations??[]};
}
const filmTaskRunner = createFilmTaskRunner({
  db,
  analyze: async (request, { signal, onProgress }) => {
    if(request.revisionOf){
      const original=filmTaskRunner.get(request.revisionOf);
      if(!original||original.conversationId!==request.conversationId||original.status!=='completed'||!original.result?.composition?.plan)throw new Error('The earlier score revision is no longer available.');
      const source=original.result,edited=reviseFilmComposition(source.composition.plan,request.text,{cues:source.cueSheet.cues,seed:request.seed??1});
      const operations=source.artifact.versionLabel==='Applied score'?filmPlanDiffOperations(source.composition.plan,edited.plan):intelligence.planToOperations(edited.plan,{name:edited.plan.brief.title});
      includePicture(operations,source.video);
      const sampleMappings=trackSampleRecommendations(edited.plan);
      const directory=resolve(process.env.CINESCORE_MEDIA_WORKSPACE??resolve(tmpdir(),'cinescore-media'),request.taskId);
      await mkdir(directory,{recursive:true,mode:0o700});
      const preview=await renderFilmPlan(edited.plan,resolve(directory,'score-preview.wav'),{signal});
      const midi=Buffer.from(writeMidi(edited.plan.tracks.flatMap(track=>track.notes),edited.plan.brief.bpm));
      await writeFile(resolve(directory,'score.mid'),midi,{mode:0o600});
      const revisionNumber=(source.revisionNumber??1)+1,previousVersion={label:source.artifact.versionLabel??`Score ${revisionNumber-1}`,revision:source.artifact.revision,audioUrl:source.artifact.audioUrl,rms:source.preview?.rms};
      const artifact={...source.artifact,revision:request.baseRevision,taskId:request.taskId,taskKind:'film',versionLabel:`Score ${revisionNumber}`,loudnessRms:preview.rms,sampleMappings,alternatives:[previousVersion,{label:`Score ${revisionNumber}`,revision:request.baseRevision,audioUrl:`/api/film/tasks/${encodeURIComponent(request.taskId)}/preview.wav`,rms:preview.rms}],exports:[{label:'Download preview WAV',format:'wav',filename:'score-preview.wav',url:`/api/film/tasks/${encodeURIComponent(request.taskId)}/preview.wav?download=1`},{label:'Download MP3',format:'mp3',filename:'score.mp3',method:'film-task-export'},{label:'Download scored video',format:'mp4',filename:'scored-video.mp4',method:'film-task-export'},{label:'Download stems ZIP',format:'stems',filename:'stems.zip',method:'film-task-export'},{label:'Download editable MIDI',format:'midi',filename:'score.mid',url:`/api/film/tasks/${encodeURIComponent(request.taskId)}/score.mid`}]};
      return {...source,revisionNumber,baseRevision:request.baseRevision,composition:{plan:edited.plan,operations},changeSet:edited.changeSet,sampleMappings,
        preview:{sizeBytes:preview.sizeBytes,durationSeconds:preview.durationSeconds,sampleRate:preview.sampleRate,rms:preview.rms,peak:preview.peak,renderer:preview.renderer,limitations:preview.limitations},artifact,
        message:{role:'assistant',text:'I made a targeted revision from your existing score. Review the visual change list, audition the versions, then apply this revision to Studio.',changeSet:edited.changeSet,sampleMappings,artifact,cueSheet:source.cueSheet}};
    }
    const source = getAsset.get(request.assetId);
    if (!source || !source.type.startsWith('video/')) throw new Error('Choose a registered video asset before scoring a scene.');
    const sourcePath = resolve(assetDir, source.id);
    const video = await analyzeVideo({
      inputPath:sourcePath,
      workspace:process.env.CINESCORE_MEDIA_WORKSPACE ?? resolve(tmpdir(), 'cinescore-media'),
      jobId:request.taskId,
      maxInputBytes:assetLimit,
      maxDurationSeconds:Number(process.env.CINESCORE_MAX_VIDEO_SECONDS ?? 600),
      maxFrames:48, frameIntervalSeconds:8, maxDimension:768,
      ffmpegPath:process.env.FFMPEG_PATH ?? 'ffmpeg', ffprobePath:process.env.FFPROBE_PATH ?? 'ffprobe',
      signal,
      onProgress: event => onProgress({ phase:`video-${event.stage}`, completed:event.total ? event.completed / event.total : 0, ...event }),
    });
    const audioAnalysis=video.extractedAudio?await analyzeExtractedAudio({inputPath:video.extractedAudio.path,ffmpegPath:process.env.FFMPEG_PATH??'ffmpeg',signal}):null;
    let visual = { status:'unavailable', observations:[], limitations:['Vision provider is not configured; no visual understanding was performed.'] };
    if (visionProvider.configured && (!visionProvider.remote || request.allowExternalProcessing === true)) {
      const rankedFrames = [...video.frames].sort((a,b)=>framePriority(a.reason)-framePriority(b.reason) || a.timestampSeconds-b.timestampSeconds).slice(0,24).sort((a,b)=>a.timestampSeconds-b.timestampSeconds);
      const frames=[]; let totalBytes=0;
      for (const frame of rankedFrames) {
        if (frame.sizeBytes > 1_500_000 || totalBytes + frame.sizeBytes > 12_000_000) continue;
        const bytes=await readFile(frame.path); totalBytes+=bytes.length;
        frames.push({timestampSeconds:frame.timestampSeconds,dataUrl:`data:image/jpeg;base64,${bytes.toString('base64')}`});
      }
      if (frames.length) {
        await onProgress({phase:'understanding-visuals',completed:.55,message:'Interpreting sampled frames with the configured vision provider.'});
        const result=await visionProvider.analyzeFrames(frames,{authorizedExternalMedia:request.allowExternalProcessing===true,prompt:'Describe visible scene content and timestamped actions for film scoring. Return concise grounded observations.',signal});
        visual={status:'available',provider:result.provider,model:result.model,groundedFrameCount:result.groundedFrameCount,observations:result.observations,limitations:result.limitations};
      }
    } else if (visionProvider.configured && visionProvider.remote && request.allowExternalProcessing !== true) {
      visual={status:'authorization-required',observations:[],limitations:['The configured vision provider is remote. No video frames were sent because external media analysis was not authorized.']};
    }
    const cueSheet=createFilmCueSheet({durationSeconds:video.metadata.durationSeconds,scenes:video.scenes,observations:visual.observations,visionStatus:visual.status==='available'?'available':'unavailable'});
    await onProgress({phase:'building-score-plan',completed:.72,message:'Building an editable score plan from the brief and available timestamp evidence.'});
    const duration=video.metadata.durationSeconds;
    const cuePoints=cueSheet.cues.map(cue=>({name:cue.title,time:cue.timeSeconds})).filter((cue,index,all)=>all.findIndex(item=>item.time===cue.time)===index).slice(0,128);
    const observationsText=visual.observations.map(item=>`${item.timestampSeconds.toFixed(2)}s: ${item.scene}; ${(item.actions??[]).join(', ')}; ${item.emotion}`).join('\n');
    const referenceAudioAnalysis=[];
    const referenceIds=Array.isArray(request.referenceAudioIds)?request.referenceAudioIds.slice(0,2):[];
    for(const [index,id] of referenceIds.entries()){
      const reference=getAsset.get(id);
      if(!reference?.type.startsWith('audio/')){referenceAudioAnalysis.push({assetId:id,status:'unavailable',limitations:['This attachment is not a registered audio asset.']});continue;}
      try{
        await onProgress({phase:'analyzing-reference-audio',completed:.58+index*.02,message:`Analyzing reference audio ${index+1} of ${referenceIds.length} locally.`});
        const analysis=await analyzeReferenceAudio({inputPath:resolve(assetDir,reference.id),workspace:process.env.CINESCORE_MEDIA_WORKSPACE??resolve(tmpdir(),'cinescore-media'),signal,maxDurationSeconds:180,maxInputBytes:assetLimit});
        referenceAudioAnalysis.push({assetId:id,name:reference.name,status:'analyzed',analysis});
      }catch(error){referenceAudioAnalysis.push({assetId:id,name:reference.name,status:'unavailable',limitations:[String(error?.message??'Audio analysis failed').slice(0,240)]});}
    }
    if((request.referenceAudioIds?.length??0)>referenceIds.length)referenceAudioAnalysis.push({status:'skipped',limitations:[`Only the first ${referenceIds.length} reference tracks are analyzed per task to bound local CPU and memory use.`]});
    const referenceNotes=referenceAudioAnalysis.filter(item=>item.status==='analyzed').map((item,index)=>{
      const analysis=item.analysis;
      return `Reference ${index+1} acoustic evidence (do not reproduce its melody or recording): estimated tempo ${analysis.rhythm.estimatedTempoBpm??'unknown'} BPM; low-frequency energy ratio ${analysis.bass.lowBandEnergyRatio}; broad timbre ${analysis.timbre.broadCharacter}; energy RMS ${analysis.energy.overallRms}. Instrumentation, groove, melody and structure were not semantically identified.`;
    });
    const brief={title:request.text.trim().slice(0,120)||'Film scene score',description:[request.text,observationsText&&`Grounded visual observations:\n${observationsText}`,referenceNotes.length&&referenceNotes.join('\n'),visual.status!=='available'&&'Visual story meaning is not available; use only the user brief and measured cut timestamps.'].filter(Boolean).join('\n\n').slice(0,2000),duration,bpm:request.bpm??100,key:request.key??'D',scale:'phrygian',cuePoints};
    const pipeline=createFilmPipeline({allowExternalProcessing:request.allowExternalProcessing===true});
    const selectedProvider=request.composer??process.env.CINESCORE_FILM_COMPOSER??'deterministic-cpu';
    await onProgress({phase:'composing',completed:.76,message:`Composing with ${selectedProvider}.`});
    const generated=await pipeline.compose({brief,providerId:selectedProvider,profileId:'cinematic-reveal',profile:PRODUCTION_PROFILES['cinematic-reveal'],seed:request.seed??1,sampleLimit:8,signal,onProgress:progress=>onProgress({phase:progress.stage??'composing',completed:progress.progress??.78,message:progress.message})});
    const plan=generated.plan;
    const operations=intelligence.planToOperations(plan,{name:brief.title});
    operations.unshift({op:'set_picture',asset:source.id,start:0,duration:video.metadata.durationSeconds});
    const sampleMappings=trackSampleRecommendations(plan);
    const previewPath=resolve(video.jobDirectory,'score-preview.wav');
    let preview;
    if(generated.render){
      await writeFile(previewPath,generated.render.audio,{mode:0o600});
      preview={sizeBytes:generated.render.audio.byteLength,durationSeconds:generated.render.durationSeconds??plan.brief.duration,sampleRate:generated.render.sampleRate??null,rms:generated.render.rms??null,peak:generated.render.peak??null,renderer:generated.render.rendererName??generated.render.rendererId,limitations:generated.render.limitations??[]};
    }else preview=await renderPlanPreview(plan,previewPath,{signal});
    const midiNotes=plan.tracks.flatMap(track=>track.notes);
    const midiBytes=Buffer.from(writeMidi(midiNotes,plan.brief.bpm));
    await writeFile(resolve(video.jobDirectory,'score.mid'),midiBytes,{mode:0o600});
    const videoLimitations=visual.status==='available'?video.limitations.filter(item=>!item.startsWith('Representative frames and extracted audio have not been interpreted')):video.limitations;
    const cleanVideo={sourceAssetId:source.id,metadata:video.metadata,scenes:video.scenes,frames:video.frames.map(({timestampSeconds,reason,sizeBytes})=>({timestampSeconds,reason,sizeBytes})),analysis:video.analysis,audioAnalysis,limitations:[...videoLimitations,...visual.limitations,...(audioAnalysis?.limitations??[])]};
    return {video:cleanVideo,visual,referenceAudioAnalysis,cueSheet,composition:{plan,operations,provider:generated.providerId},projectId:request.projectId,baseRevision:request.baseRevision,
      preview:{sizeBytes:preview.sizeBytes,durationSeconds:preview.durationSeconds,sampleRate:preview.sampleRate,rms:preview.rms,peak:preview.peak,renderer:preview.renderer,limitations:preview.limitations},
      revisionNumber:1,sampleMappings,artifact:{title:brief.title,duration,videoUrl:`/api/assets/${encodeURIComponent(source.id)}`,audioUrl:`/api/film/tasks/${encodeURIComponent(request.taskId)}/preview.wav`,projectId:request.projectId,revision:request.baseRevision,taskId:request.taskId,taskKind:'film',versionLabel:'Score 1',loudnessRms:preview.rms,sampleMappings,exports:[{label:'Download preview WAV',format:'wav',filename:`${brief.title}.wav`,url:`/api/film/tasks/${encodeURIComponent(request.taskId)}/preview.wav?download=1`},{label:'Download MP3',format:'mp3',filename:`${brief.title}.mp3`,method:'film-task-export'},{label:'Download scored video',format:'mp4',filename:`${brief.title}-scored.mp4`,method:'film-task-export'},{label:'Download stems ZIP',format:'stems',filename:`${brief.title}-stems.zip`,method:'film-task-export'},{label:'Download editable MIDI',format:'midi',filename:`${brief.title}.mid`,url:`/api/film/tasks/${encodeURIComponent(request.taskId)}/score.mid`} ]},
      message:{role:'assistant',text:visual.status==='available'?'I analyzed the sampled frames and prepared a timestamped, editable score plan. Review the cues before applying it.':visual.status==='authorization-required'?'I detected the scene boundaries and prepared a draft score from your brief. Visual understanding is waiting for your media-sharing choice.':'I detected the scene boundaries and prepared a draft score from your brief. No visual understanding was performed because no vision provider is configured.',sampleMappings,cueSheet:{cues:cueSheet.cues.map(cue=>({id:cue.id,start:cue.timeSeconds,timeSeconds:cue.timeSeconds,label:cue.title,title:cue.title,source:cue.source,treatment:cue.musicalIntent?.suggestion??'Review this timestamp and choose a musical treatment.'}))}}};
  },
});
filmTaskRunner.recover();
const taskRunner = createTaskRunner({
  db,
  getRevision: () => snapshot().revision,
  generate: async (request, { signal, onProgress }) => {
    const engine = request.provider === 'zcode-ai' ? compositionProvider : localCompositionEngines.get(request.provider);
    if (request.provider !== 'deterministic-cpu' && !engine?.configured) throw new Error(`Composition engine ${request.provider} is not configured`);
    onProgress({ phase:'retrieving-local-context', completed:0.15 });
    const profileId = request.profileId ?? 'cinematic-reveal';
    const profile = intelligence.store.getProfile(profileId)?.settings ?? PRODUCTION_PROFILES[profileId];
    if (!profile) throw new TypeError(`Unknown production profile: ${profileId}`);
    const plan = await createCompositionPlan(request.brief, {
      profileId, profile, seed:request.seed ?? 1, sampleLimit:request.sampleLimit ?? 8,
      sampleSearch: async ({ query, limit }) => intelligence.search({ text:query, profileId, context:'composition', limit }),
      symbolicProvider: engine?.configured
        ? input => engine.generateNotes(input, { signal, onProgress })
        : undefined,
    });
    if (signal.aborted) throw signal.reason;
    onProgress({ phase:'proposal-ready', completed:0.9 });
    const operations = intelligence.planToOperations(plan, { name:request.brief.title });
    return { plan, operations, summary:{ trackCount:plan.tracks.length, noteCount:plan.tracks.reduce((n, track) => n + track.notes.length, 0), sampleCount:plan.samples.length } };
  },
  apply: async (proposal, revision) => runTool('apply_edits', {
    revision, label:`Apply supervised AI composition: ${proposal.plan.brief.title}`.slice(0, 256), operations:proposal.operations,
  }, 'ai-task'),
});
taskRunner.recover();
const updateProject = db.prepare('UPDATE project SET revision = ?, json = ? WHERE singleton = 1');
const addActivity = db.prepare('INSERT INTO activity VALUES (?, ?, ?, ?)');
const addRevision = db.prepare('INSERT INTO project_history VALUES (?, ?, ?, ?, ?)');
const getHistory = db.prepare(`
  SELECT revision, label, actor, time, json_extract(json, '$.name') AS name
  FROM project_history ORDER BY revision DESC
`);
const getRevision = db.prepare('SELECT revision, label, actor, time, json FROM project_history WHERE revision = ?');

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function transaction(work, mode = 'IMMEDIATE') {
  db.exec(`BEGIN ${mode}`);
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function snapshot() {
  const state = getWorkspaceState.get();
  const head = getWorkspaceProject.get(state.active_id);
  // `revision` remains the legacy global write fence consumed by app.js. Each
  // project's head is still independent; `headRevision` exposes its last save.
  return { revision: state.global_revision, globalRevision: state.global_revision, headRevision: head.revision, projectId: head.id,
    project: JSON.parse(head.json), activity: getActivity.all() };
}

function workspaceList() {
  const state = getWorkspaceState.get();
  return db.prepare('SELECT id, name, revision, updated_at AS updatedAt FROM project_workspace ORDER BY updated_at DESC, name COLLATE NOCASE')
    .all().map(project => ({ ...project, active: project.id === state.active_id }));
}

function commitWorkspaceProject(id, project, label, actor = 'studio') {
  validateProject(project);
  const state = getWorkspaceState.get();
  const revision = state.global_revision + 1;
  const serialized = JSON.stringify(project);
  const time = new Date().toISOString();
  db.prepare('UPDATE project_workspace SET name = ?, revision = ?, json = ?, updated_at = ? WHERE id = ?')
    .run(project.name, revision, serialized, time, id);
  db.prepare('UPDATE workspace_state SET global_revision = ? WHERE singleton = 1').run(revision);
  updateProject.run(revision, serialized);
  addActivity.run(revision, label, actor, time);
  addRevision.run(revision, serialized, label, actor, time);
}

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const string = (value, max = 256) => typeof value === 'string' && value.length <= max;
const name = value => string(value) && value.trim().length !== 0;
const number = (value, min = 0, max = Number.MAX_SAFE_INTEGER) =>
  Number.isFinite(value) && value >= min && value <= max;
const positive = value => value > 0 && number(value);
const bool = value => typeof value === 'boolean';

function check(condition, field) {
  if (!condition) throw new HttpError(400, `Invalid ${field}`);
}

function collection(items, field, validate) {
  check(Array.isArray(items), field);
  const ids = new Set();
  for (const [index, item] of items.entries()) {
    const path = `${field}[${index}]`;
    check(record(item), path);
    check(name(item.id) && !ids.has(item.id), `${path}.id`);
    ids.add(item.id);
    validate(item, path);
  }
}

const timelineLimit = 86400;
function timedRange(start, duration) { return number(start,0,timelineLimit) && number(duration,1e-6,timelineLimit-start); }

function validateProject(project) {
  check(record(project), 'project');
  for (const field of ['name', 'key']) check(name(project[field]), field);
  for (const field of ['bpm', 'fps']) check(positive(project[field]), field);
  check(number(project.master,0,4) && number(project.duration,0,timelineLimit), 'master or duration');
  check(Array.isArray(project.tracks) && project.tracks.length<=512,'track count');
  check(Array.isArray(project.markers) && project.markers.length<=5000,'marker count');
  check(project.buses===undefined || (Array.isArray(project.buses) && project.buses.length<=64),'bus count');
  let clips=0, notes=0, automation=0;

  const referenced = new Set();
  function reference(id, path) {
    check(typeof id === 'string' && assetId.test(id), path);
    referenced.add(id);
  }

  const busIds = new Set();
  if (project.buses !== undefined) collection(project.buses, 'buses', (bus, path) => {
    check(name(bus.name) && number(bus.gain,0,4) && number(bus.pan,-1,1) && bool(bus.mute), path);
    if (bus.fx !== undefined) validateEffects(bus.fx, `${path}.fx`);
    busIds.add(bus.id);
  });
  const trackIds = new Set(Array.isArray(project.tracks) ? project.tracks.map(t=>t?.id) : []);
  collection(project.tracks, 'tracks', (track, path) => {
    if (track.bus != null) check(busIds.has(track.bus), `${path}.bus`);
    if (track.duck != null) check(record(track.duck) && track.duck.source!==track.id && trackIds.has(track.duck.source) && number(track.duck.amount,0,1), `${path}.duck`);
    if (track.automation !== undefined) {
      check(record(track.automation), `${path}.automation`);
      for (const [key,min,max] of [['gain',0,4],['pan',-1,1]]) if (track.automation[key] !== undefined) {
        const points=track.automation[key];
        check(Array.isArray(points) && (automation+=points.length)<=30000,'automation count');
        check(Array.isArray(points) && points.length<=10000 && points.every((pt,i)=>record(pt) && number(pt.time,0,86400) && number(pt.value,min,max) && (!i||pt.time>points[i-1].time)),`${path}.automation.${key}`);
      }
    }

    check(name(track.name), `${path}.name`);
    check(name(track.color) && /^[#a-z0-9(),.%+ /-]+$/i.test(track.color), `${path}.color`);
    check(number(track.gain), `${path}.gain`);
    check(number(track.pan, -1, 1), `${path}.pan`);
    check(bool(track.mute) && bool(track.solo), `${path}.mute/solo`);
    check(track.kind === undefined || track.kind === 'audio' || track.kind === 'midi', `${path}.kind`);
    if (track.fx !== undefined) validateEffects(track.fx, `${path}.fx`);

    check(Array.isArray(track.clips) && (clips+=track.clips.length)<=20000,'clip count');
    collection(track.clips, `${path}.clips`, (clip, clipPath) => {
      check(name(clip.name), `${clipPath}.name`);
      reference(clip.asset, `${clipPath}.asset`);
      check(timedRange(clip.start,clip.duration) && timedRange(clip.offset,clip.duration) && number(clip.gain,0,4),`${clipPath}.timing or gain`);
      for (const field of ['fadeIn', 'fadeOut']) check(number(clip[field], 0, clip.duration), `${clipPath}.${field}`);
    });

    if (track.kind === 'midi') {
      check(['sine', 'triangle', 'square', 'sawtooth', 'sample'].includes(track.instrument), `${path}.instrument`);
      if (track.instrument==='sample') {
        check(Array.isArray(track.sampleMap)&&track.sampleMap.length>0&&track.sampleMap.length<=128,`${path}.sampleMap`);
        const zones=new Set();
        for(const zone of track.sampleMap){
          check(record(zone)&&Number.isInteger(zone.pitch)&&number(zone.pitch,0,127),`${path}.sampleMap pitch`);
          const lowPitch=zone.lowPitch??0, highPitch=zone.highPitch??127, velocityLow=zone.velocityLow??0, velocityHigh=zone.velocityHigh??1;
          check(Number.isInteger(lowPitch)&&number(lowPitch,0,127)&&Number.isInteger(highPitch)&&number(highPitch,lowPitch,127),`${path}.sampleMap key range`);
          check(number(velocityLow,0,1)&&number(velocityHigh,velocityLow,1)&&velocityLow<velocityHigh,`${path}.sampleMap velocity range`);
          check(zone.articulation===undefined||name(zone.articulation),`${path}.sampleMap articulation`);
          const key=[zone.pitch,lowPitch,highPitch,velocityLow,velocityHigh,zone.articulation??''].join(':');
          check(!zones.has(key),`${path}.sampleMap duplicate zone`);zones.add(key);
          reference(zone.asset,`${path}.sampleMap asset`);check(getAsset.get(zone.asset)?.type.startsWith('audio/'),`${path}.sampleMap audio`);
        }
      }
      check(Array.isArray(track.notes) && (notes+=track.notes.length)<=60000,'note count');
      collection(track.notes, `${path}.notes`, (note, notePath) => {
        check(Number.isInteger(note.pitch) && number(note.pitch, 0, 127), `${notePath}.pitch`);
        check(timedRange(note.start,note.duration), `${notePath}.timing`);
        check(number(note.velocity, 0, 1), `${notePath}.velocity`);
        if(note.articulation!==undefined)check(name(note.articulation),`${notePath}.articulation`);
      });
    }
  });

  collection(project.markers, 'markers', (marker, path) => {
    check(name(marker.name) && number(marker.time,0,timelineLimit), path);
  });
  if (project.loop !== null) {
    check(record(project.loop) && number(project.loop.start,0,timelineLimit) && number(project.loop.end,0,timelineLimit)
      && project.loop.start < project.loop.end, 'loop');
  }
  if (project.video !== null) {
    check(record(project.video) && number(project.video.start,0,timelineLimit), 'video');
    reference(project.video.asset, 'video.asset');
    if (project.video.duration !== undefined) check(timedRange(project.video.start,project.video.duration), 'video.duration');
  }
  for (const id of referenced) check(getAsset.get(id), `asset reference ${id}`);
}

function validateEffects(effects, path) {
  function settings(value) {
    return record(value) && Object.values(value).every(
      param => param === null || bool(param) || string(param) || Number.isFinite(param)
    ) && (value.bypass === undefined || bool(value.bypass))
      && (value.enabled === undefined || bool(value.enabled));
  }
  const effect = value => settings(value) && name(value.type);

  if (Array.isArray(effects)) check(effects.length<=24 && effects.every(effect), path);
  else if (record(effects) && effects.type === undefined) {
    check(Object.keys(effects).length<=24 && Object.values(effects).every(value =>
      value === null || bool(value) || Number.isFinite(value) || settings(value)), path);
  } else check(effect(effects), path);
}

function seedProject() {
  let seed;
  try {
    seed = JSON.parse(readFileSync(resolve(runtimeDir, 'seed.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return {
      name: 'Untitled Project', bpm: 120, key: 'C major', fps: 24,
      tracks: [], markers: [], loop: null, master: 1, video: null, duration: 0,
    };
  }
  return record(seed) && Object.hasOwn(seed, 'project') ? seed.project : seed;
}

transaction(() => {
  const current = getProject.get();
  if (current) {
    // Older databases only contain one project snapshot, even when they have activity for earlier saves.
    db.prepare(`
      INSERT OR IGNORE INTO project_history
      SELECT p.revision, p.json, COALESCE(a.label, ?), COALESCE(a.actor, 'studio'), a.time
      FROM project p LEFT JOIN activity a ON a.revision = p.revision
    `).run(current.revision === 0 ? 'Initial project' : 'Existing project');
    const existing = db.prepare('SELECT id FROM project_workspace LIMIT 1').get();
    if (!existing) {
      const id = randomBytes(16).toString('hex');
      const project = JSON.parse(current.json);
      db.prepare('INSERT INTO project_workspace VALUES (?, ?, ?, ?, ?)')
        .run(id, project.name, current.revision, current.json, new Date().toISOString());
      db.prepare('INSERT INTO workspace_state VALUES (1, ?, ?)').run(id, current.revision);
    }
    return;
  }
  const project = seedProject();
  validateProject(project);
  const serialized = JSON.stringify(project);
  db.prepare('INSERT INTO project VALUES (1, 0, ?)').run(serialized);
  addRevision.run(0, serialized, 'Initial project', 'studio', new Date().toISOString());
  const id = randomBytes(16).toString('hex');
  db.prepare('INSERT INTO project_workspace VALUES (?, ?, 0, ?, ?)').run(id, project.name, serialized, new Date().toISOString());
  db.prepare('INSERT INTO workspace_state VALUES (1, ?, 0)').run(id);
});

const mediaTypes = {
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.aif': 'audio/aiff', '.aiff': 'audio/aiff',
  '.flac': 'audio/flac', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.m4a': 'audio/mp4',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.mid': 'audio/midi', '.midi': 'audio/midi', '.aac': 'audio/aac',
};
const staticTypes = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};

function bodyLimit(req, limit) {
  if (Number(req.headers['content-length']) > limit) throw new HttpError(413, 'Request body too large');
}

async function readProjectUpdate(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new HttpError(415, 'Expected application/json');
  }
  bodyLimit(req, projectLimit);
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > projectLimit) throw new HttpError(413, 'Request body too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function importMetadata(req) {
  const filename = decodePath(req.headers['x-filename'] ?? '');
  check(name(filename) && !/[\/\\\x00-\x1f\x7f]/.test(filename) && filename !== '.' && filename !== '..',
    'X-Filename');
  const declared = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  const type = declared === 'application/octet-stream' ? mediaTypes[extname(filename).toLowerCase()] : declared;
  if (type === 'application/json' && extname(filename).toLowerCase() === '.json') return { name: filename, type };
  if (!type || !/^(?:(?:audio|video)\/[a-z0-9][a-z0-9.+-]*|application\/(?:ogg|x-midi))$/.test(type)) {
    throw new HttpError(415, 'Expected an audio, video, or MIDI content type');
  }
  return { name: filename, type };
}

async function importAsset(req) {
  try { return await storeAsset(req); }
  catch (error) {
    if (storageDenied(error)) throw new HttpError(403, 'CineScore cannot write to the asset store. Check local folder permissions.');
    throw error;
  }
}

async function storeAsset(req) {
  const expected = req.headers['x-restore-asset'];
  const original = expected ? (assetId.test(expected) && getAsset.get(expected)) : null;
  if (expected !== undefined && !original) throw new HttpError(404, 'Asset to restore is not registered');
  const { name, type } = original ?? importMetadata(req);
  bodyLimit(req, assetLimit);
  const temporary = resolve(assetDir, `.upload-${randomBytes(16).toString('hex')}`);
  const hash = createHash('sha256');
  const file = await open(temporary, 'wx', 0o600);
  let size = 0;
  try {
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        size += chunk.length;
        if (size > assetLimit) throw new HttpError(413, 'Request body too large');
        hash.update(chunk);
        await file.writeFile(chunk);
      }
      check(size > 0, 'empty asset');
      await file.sync();
    } finally {
      await file.close();
    }
    const id = hash.digest('hex');
    if (original && id !== expected) throw new HttpError(422, 'This is not the original recording. No asset was changed.');
    const destination = resolve(assetDir, id);
    try {
      await link(temporary, destination);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await lstat(destination).catch(e => {
        if (e.code !== 'ENOENT') throw e;
        return null;
      });
      if (existing?.isDirectory()) {
        throw new HttpError(422, 'Asset storage is blocked by a folder. Move the folder out of the asset store, then re-import the original.');
      }
      // The upload's hash proves it is the original content. Atomic replacement
      // also repairs same-size corruption and never exposes a partial file.
      await rename(temporary, destination).catch(e => {
        if (e.code === 'EISDIR' || e.code === 'ENOTDIR') throw new HttpError(422, 'Asset storage is blocked by a folder. Move it and retry the import.');
        throw e;
      });
    }
    insertAsset.run(id, name, size, type);
    return getAsset.get(id);
  } finally {
    await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

let activeDeliveries = 0;

function deliveryOptions(req) {
  const query = new URL(req.url, 'http://localhost').searchParams;
  const format = query.get('format');
  const mode = query.get('mode') ?? 'music';
  const master = query.get('master') === '1';
  const offset = query.get('offset') ?? '0';
  check(format === 'mp3' || format === 'mp4' || format === 'wav' || format === 'loudness', 'delivery format');
  check(query.get('master') === null || ['0','1'].includes(query.get('master')), 'mastering option');
  check(!master || format === 'wav' || format === 'mp3', 'mastering format');
  check(['music', 'source', 'combined'].includes(mode), 'delivery mode');
  if(format==='loudness')check(mode==='music' && Number(offset)===0,'loudness analysis');
  if(format==='wav' && !master)check(mode==='source' && Number(offset)===0,'source WAV extraction');
  check(/^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(offset) && number(Number(offset), 0, 86_400),
    'delivery offset (expected 0–86400 seconds)');

  const id = query.get('asset') || null;
  const needsAsset = format === 'mp4' || mode !== 'music';
  if (needsAsset || id) check(id && assetId.test(id), 'delivery asset (expected a SHA-256 ID)');
  const registered = id ? getAsset.get(id) : null;
  if (id && !registered) throw new HttpError(404, 'Delivery asset not found');
  return { format, mode, master, offset: Number(offset), asset: needsAsset ? resolve(assetDir, id) : null, assetSize: registered?.size };
}

async function receiveScore(req, file, required) {
  if (!required) {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      if (chunk.length) throw new HttpError(400, 'Source-only delivery requires an empty body');
    }
    return;
  }
  const handle = await open(file, 'wx', 0o600);
  let size = 0;
  try {
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > assetLimit) throw new HttpError(413, 'Rendered WAV exceeds the delivery size limit');
      await handle.writeFile(chunk);
    }
  } finally {
    await handle.close();
  }
  if (!size) throw new HttpError(400, 'A rendered WAV is required for music or combined delivery');
}

function deliveryArgs({ format, mode, offset, asset, transcode, master }, score, output) {
  const movie = format === 'mp4';
  const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-max_alloc', '134217728',
    '-filter_complex_threads', '2'];
  if (asset) args.push('-protocol_whitelist', 'file', '-format_whitelist',
    'mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,wav,mp3,aiff,flac,ogg,aac', '-threads', '2', '-i', asset);
  if (mode !== 'source') args.push('-protocol_whitelist', 'file', '-f', 'wav', '-threads', '2', '-i', score);

  const filters = [];
  if (mode !== 'music') {
    const delay = !movie && offset ? `,adelay=${Math.round(offset * 48000)}S:all=1` : '';
    filters.push(`[0:a:0]aresample=48000:async=1:first_pts=0${delay}[source]`);
  }
  if (mode !== 'source') {
    const index = asset ? 1 : 0;
    const trim = movie && offset ? `atrim=start=${offset.toFixed(6)},asetpts=PTS-STARTPTS` : 'anull';
    filters.push(`[${index}:a:0]${trim}[music]`);
  }
  let audio = `[${mode}]`;
  if (mode === 'combined') {
    filters.push('[source][music]amix=inputs=2:duration=longest:normalize=0,alimiter=limit=0.95:level=0:latency=1[mix]');
    audio = '[mix]';
  }
  if (movie) {
    filters.push(`${audio}apad[audio]`);
    audio = '[audio]';
    args.push('-map','0:V:0',...(transcode?['-c:v','libx264','-threads','2','-preset','fast','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-pix_fmt','yuv420p']:['-c:v','copy']),'-shortest','-movflags','+faststart');
  } else {
    args.push('-vn', '-ac', '2');
  }
  if (master) {
    filters.push(`${audio}loudnorm=I=-16:TP=-1:LRA=11:linear=true[mastered]`);
    audio = '[mastered]';
  }
  args.push('-filter_complex', filters.join(';'), '-map', audio, '-map_metadata', '-1', '-map_chapters', '-1',
    ...(format==='wav'?['-c:a','pcm_s24le','-ar','48000']:['-c:a',movie?'aac':'libmp3lame','-b:a','192k']), '-fs', String(assetLimit), '-f', format, output);
  return args;
}

function renderDelivery(options, score, output, directory, signal) {
  signal.throwIfAborted();
  return new Promise((done, fail) => {
    const analysis = options.format==='loudness';
    const args=analysis?['-hide_banner','-nostdin','-max_alloc','134217728','-filter_threads','2','-protocol_whitelist','file','-f','wav','-i',score,'-af','ebur128=peak=true','-f','null','-']:deliveryArgs(options,score,output);
    const child = spawn(process.env.FFMPEG_PATH ?? 'ffmpeg', args, {
      cwd: directory, stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    let failure;
    const cancel = () => child.kill('SIGKILL');
    signal.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => {
      failure = new HttpError(504, 'FFmpeg delivery timed out');
      cancel();
    }, deliveryTimeout);
    child.stderr.on('data', chunk => { stderr = (stderr + chunk.toString()).slice(-8192); });
    child.once('error', error => {
      failure ??= new HttpError(503, error.code === 'ENOENT' ? 'FFmpeg is unavailable' : 'Could not start FFmpeg');
    });
    child.once('close', code => {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
      if (failure || signal.aborted) return fail(failure ?? signal.reason);
      if (code === 0) return done(analysis ? parseEbuR128(stderr) : undefined);
      if (/(?:0:V:0|video).*matches no streams/i.test(stderr)) {
        return fail(new HttpError(422, 'The selected asset has no picture stream'));
      }
      if (/matches no streams|cannot find a matching stream/i.test(stderr) && options.mode !== 'music') {
        return fail(new HttpError(422, 'The selected asset has no source audio stream'));
      }
      if (/matches no streams|invalid start code|no .data. tag found|invalid.*wav/i.test(stderr)) {
        return fail(new HttpError(422, 'The rendered WAV is unreadable or has no audio stream'));
      }
      if (/not currently supported in container|could not find tag for codec/i.test(stderr)) {
        const error=new HttpError(422,'The picture codec cannot be copied into MP4');error.transcode=true;return fail(error);
      }
      fail(new HttpError(422, 'FFmpeg could not render this delivery. Check that the selected media is playable and the score is a valid WAV.'));
    });
  });
}

async function deliver(req, res) {
  const options = deliveryOptions(req);
  bodyLimit(req, assetLimit);
  if (activeDeliveries >= deliverySlots) throw new HttpError(503, 'Delivery is busy. Try again shortly.');
  activeDeliveries += 1;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  let directory;
  try {
    directory = await mkdtemp(resolve(runtimeDir, '.delivery-'));
    const score = resolve(directory, 'score.wav');
    const output = resolve(directory, `delivery.${options.format}`);
    if (options.asset) await (await openAssetFile(options.asset, options.assetSize)).close();
    await receiveScore(req, score, options.mode !== 'source');
    if(options.format==='loudness'){
      const metrics=await renderDelivery(options,score,output,directory,controller.signal);
      return json(res,200,metrics);
    }
    try { await renderDelivery(options, score, output, directory, controller.signal); }
    catch (error) {
      if(options.format!=='mp4'||!error.transcode)throw error;
      await rm(output,{force:true});
      await renderDelivery({...options,transcode:true},score,output,directory,controller.signal);
    }
    const { size } = await stat(output);
    if (size >= assetLimit) throw new HttpError(413, 'Delivery exceeds the output size limit');
    if (!size) throw new HttpError(422, 'FFmpeg produced an empty delivery');
    res.setHeader('Content-Disposition', `attachment; filename="delivery.${options.format}"`);
    await serveFile(req, res, output, size, options.format === 'mp4' ? 'video/mp4' : options.format==='wav'?'audio/wav':'audio/mpeg');
  } finally {
    activeDeliveries -= 1;
    res.removeListener('close', cancel);
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

async function deliverFilmTask(req,res,task,format,mode='music') {
  if(!['mp3','mp4','stems'].includes(format)||!['music','combined'].includes(mode)||format==='stems'&&mode!=='music')throw new HttpError(400,'Choose MP3, MP4, or music-only stems.');
  const sourceId=task.request?.assetId,source=sourceId?getAsset.get(sourceId):null;
  if(format==='mp4'&&(!source||!source.type.startsWith('video/')))throw new HttpError(422,'This score has no registered source video.');
  if(format==='mp4'&&mode==='combined'&&!task.result.video.metadata.audioStreams?.length)throw new HttpError(422,'The source video has no audio stream to combine.');
  if(activeDeliveries>=deliverySlots)throw new HttpError(503,'Delivery is busy. Try again shortly.');
  activeDeliveries+=1;const controller=new AbortController(),cancel=()=>controller.abort();res.once('close',cancel);let directory;
  try{
    directory=await mkdtemp(resolve(runtimeDir,'.film-delivery-'));
    const score=resolve(process.env.CINESCORE_MEDIA_WORKSPACE??resolve(tmpdir(),'cinescore-media'),task.id,'score-preview.wav');
    const scoreInfo=await stat(score).catch(()=>null);if(!scoreInfo?.isFile()||scoreInfo.size>assetLimit)throw new HttpError(404,'Score preview not found.');
    if(format==='stems'){
      const plan=task.result.composition?.plan;if(!plan?.tracks?.length||plan.tracks.length>64)throw new HttpError(422,'This score has no bounded editable tracks for stem rendering.');
      const entries=[{name:'README.txt',data:Buffer.from(`CineScore stems for ${task.result.artifact.title}\nEach track is a separate WAV rendered from the editable symbolic arrangement. Renderer: ${filmRenderer?.name??'CPU oscillator fallback'}.\nA synthetic preview or local renderer output is not a claim of subjective mix quality.\n`)}];let total=entries[0].data.length;
      for(const [index,track] of plan.tracks.entries()){
        controller.signal.throwIfAborted();
        const path=resolve(directory,`stem-${index+1}.wav`),single={...structuredClone(plan),tracks:[structuredClone(track)]};
        const rendered=await renderFilmPlan(single,path,{signal:controller.signal});if(rendered.sizeBytes>assetLimit||total+rendered.sizeBytes>assetLimit)throw new HttpError(413,'Rendered stems exceed the 512 MiB delivery limit.');
        const safeName=String(track.name??`track-${index+1}`).normalize('NFKD').replace(/[^a-z0-9._-]+/gi,'-').replace(/^-+|-+$/g,'').slice(0,72)||`track-${index+1}`;
        const data=await readFile(path);entries.push({name:`${String(index+1).padStart(2,'0')}-${safeName}.wav`,data});total+=data.length;
      }
      const archive=createZip(entries),output=resolve(directory,'stems.zip');await writeFile(output,archive,{mode:0o600});
      res.setHeader('Content-Disposition',`attachment; filename="${task.result.artifact.title.replace(/[^a-z0-9._-]+/gi,'-').slice(0,80)||'cinescore'}-stems.zip"`);
      return serveFile(req,res,output,archive.length,'application/zip');
    }
    const output=resolve(directory,`score.${format}`),options={format,mode,master:format==='mp3',offset:0,asset:format==='mp4'?resolve(assetDir,source.id):null,assetSize:source?.size};
    if(options.asset)await(await openAssetFile(options.asset,options.assetSize)).close();
    try{await renderDelivery(options,score,output,directory,controller.signal);}catch(error){if(format!=='mp4'||!error.transcode)throw error;await rm(output,{force:true});await renderDelivery({...options,transcode:true},score,output,directory,controller.signal);}
    const {size}=await stat(output);if(!size||size>=assetLimit)throw new HttpError(413,'Rendered delivery exceeds the output size limit.');
    res.setHeader('Content-Disposition',`attachment; filename="${task.result.artifact.title.replace(/[^a-z0-9._-]+/gi,'-').slice(0,80)||'cinescore'}.${format}"`);
    return serveFile(req,res,output,size,format==='mp4'?'video/mp4':'audio/mpeg');
  }finally{activeDeliveries-=1;res.removeListener('close',cancel);if(directory)await rm(directory,{recursive:true,force:true});}
}

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function decodePath(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    throw new HttpError(400, 'Invalid URL encoding');
  }
}

function rangeOf(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Math.min(Number(match[2]), size);
    return suffix > 0 ? { start: size - suffix, end: size - 1 } : null;
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : null;
}

async function openAssetFile(file, size) {
  const damaged = () => new HttpError(422, 'Asset file is damaged. Re-import the original file to restore it.');
  let handle;
  try {
    // Managed slots contain regular files, never symlinks. Non-blocking open
    // lets us reject a replaced FIFO without waiting for a writer.
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const disk = await handle.stat();
    if (!disk.isFile() || disk.size !== size) throw damaged();
    return handle;
  } catch (error) {
    await handle?.close();
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) {
      throw new HttpError(404, 'Asset file is missing. Re-import the original file to restore it.');
    }
    if (['ELOOP', 'EMLINK'].includes(error.code)) throw damaged();
    if (storageDenied(error)) throw new HttpError(403, 'CineScore cannot read the asset. Check local file permissions.');
    throw error;
  }
}

async function serveFile(req, res, file, size, type, media = false) {
  const handle = media ? await openAssetFile(file, size) : await open(file);
  try {
    const headers = { 'Content-Type': type, 'Content-Length': size };
    if (type === 'application/json') headers['Content-Disposition'] = 'attachment';
    let status = 200;
    let range;
    if (media) {
      headers['Accept-Ranges'] = 'bytes';
      headers['Content-Security-Policy'] = 'sandbox';
      if (req.headers.range !== undefined) {
        range = rangeOf(req.headers.range, size);
        if (!range) {
          res.writeHead(416, { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}` });
          res.end();
          return;
        }
        status = 206;
        headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
        headers['Content-Length'] = range.end - range.start + 1;
      }
    }
    res.writeHead(status, headers);
    if (req.method === 'HEAD') res.end();
    else await pipeline(handle.createReadStream({ ...range, autoClose: false }), res);
  } finally {
    await handle.close();
  }
}

async function serveStatic(req, res, path) {
  const segments = path.slice(1).split('/');
  if (/[\\\x00-\x1f\x7f]/.test(path) || segments.some(segment => segment.startsWith('.'))) {
    throw new HttpError(404, 'Not found');
  }
  let file, info;
  try {
    const base = await realpath(publicDir);
    file = await realpath(resolve(base, path === '/' ? 'index.html' : segments.join('/')));
    if (!file.startsWith(base + sep)) throw new HttpError(404, 'Not found');
    info = await stat(file);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new HttpError(404, 'Not found');
    throw error;
  }
  const type = staticTypes[extname(file).toLowerCase()];
  if (!info.isFile() || !type) throw new HttpError(404, 'Not found');
  await serveFile(req, res, file, info.size, type);
}

const subscribers = new Set();
function sendEvent(res, event) {
  if (!res.write(event)) res.destroy();
}

function formatProjectEvent(state) {
  return `id: ${state.revision}\nevent: project\ndata: ${JSON.stringify(state)}\n\n`;
}

const heartbeat = setInterval(() => {
  for (const res of subscribers) sendEvent(res, ': heartbeat\n\n');
}, 15000);
heartbeat.unref();

function requireToken(req, res) {
  const provided = Buffer.from(req.headers.authorization ?? '');
  if (provided.length !== authorization.length || !timingSafeEqual(provided, authorization)) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    throw new HttpError(401, 'Bearer token required');
  }
}

function framePriority(reason = '') {
  if (reason.includes('after scene boundary')) return 0;
  if (reason.includes('before scene boundary')) return 1;
  if (reason.includes('scene representative')) return 2;
  return 3;
}

function trackSampleRecommendations(plan) {
  const candidates=[];
  for(const track of plan.tracks){
    const found=intelligence.search({text:`${track.name} ${track.role} ${track.instrument} cinematic`,profileId:'cinematic-reveal',context:'composition',limit:20});
    candidates.push(...found);
  }
  const byId=new Map(candidates.map(candidate=>[candidate.contentId??candidate.id,candidate]));
  return recommendTrackSampleMappings({tracks:plan.tracks,candidates:[...byId.values()],profile:PRODUCTION_PROFILES['cinematic-reveal']}).map(mapping=>{
    const track=plan.tracks.find(item=>item.id===mapping.trackId),zones=track?.sampleMap??[];
    if(!zones.length)return mapping;
    const selected=new Set(zones.map(zone=>zone.asset));
    return {...mapping,recommendations:mapping.recommendations.map(item=>selected.has(item.contentId)?{...item,assetId:item.contentId,requiresImport:false,zone:zones.find(zone=>zone.asset===item.contentId)}:item)};
  });
}

async function resolveSampleZones(plan,{onProgress=()=>{}}={}){
  let mapped=0,totalBytes=0;const MAX_AUTO_TRACKS=8,MAX_AUTO_FILE=32*1024*1024,MAX_AUTO_TOTAL=128*1024*1024;
  for(const track of plan.tracks){
    if(track.sampleMap?.some(zone=>assetId.test(String(zone.asset))&&getAsset.get(zone.asset)))continue;
    if(mapped>=MAX_AUTO_TRACKS)break;
    const mapping=trackSampleRecommendations({tracks:[track]})[0];
    for(const candidate of mapping?.recommendations??[]){
      let mappedAsset=candidate.assetId&&getAsset.get(candidate.assetId)?.type.startsWith('audio/')?candidate.assetId:null;
      if(!mappedAsset&&assetId.test(String(candidate.catalogueId??''))){
        let indexed;try{indexed=await sampleCatalogue.preview(candidate.catalogueId);}catch{indexed=null;}
        const size=indexed?.item?.size??0;await indexed?.handle.close().catch(()=>{});
        if(size>MAX_AUTO_FILE||totalBytes+size>MAX_AUTO_TOTAL)continue;
        if(size){const imported=await sampleCatalogue.import(candidate.catalogueId).catch(()=>null);if(imported){mappedAsset=imported.id;totalBytes+=size;}}
      }
      if(!mappedAsset)continue;
      const range=candidate.pitchRange,root=candidate.rootPitch,zone={asset:mappedAsset,pitch:root,lowPitch:Math.min(range?.[0]??0,root),highPitch:Math.max(range?.[1]??127,root),velocityLow:0,velocityHigh:1,...(candidate.compatibleArticulations?.[0]?{articulation:candidate.compatibleArticulations[0]}:{})};
      track.instrument='sample';track.sampleMap=[zone];mapped++;
      await onProgress({phase:'sample-mapping',mappedTracks:mapped,trackCount:plan.tracks.length});
      break;
    }
  }
  return plan.tracks.filter(track=>track.sampleMap?.length).map(track=>({trackId:track.id,zones:track.sampleMap}));
}

function includePicture(operations, video) {
  if (video?.sourceAssetId && !operations.some(operation => operation.op === 'set_picture')) {
    operations.unshift({ op:'set_picture', asset:video.sourceAssetId, start:0, ...(Number.isFinite(video.metadata?.durationSeconds) ? { duration:video.metadata.durationSeconds } : {}) });
  }
  return operations;
}

function conversationPayload(id) {
  const conversation=chatStore.get(id);
  if (!conversation) throw new HttpError(404,'Conversation not found');
  const messages=chatStore.messages(id).map(message=>({...message,attachments:message.assetIds.map(assetId=>getAsset.get(assetId)).filter(Boolean).map(asset=>({id:asset.id,name:asset.name,type:asset.type,kind:asset.type.startsWith('video/')?'video':asset.type.startsWith('audio/')?'audio':'midi'}))}));
  const tasks=[];
  for (const message of messages) if (message.taskId && !tasks.some(task=>task.id===message.taskId)) {
    const film=filmTaskRunner.get(message.taskId);
    if (film) tasks.push({...film,progress:Number(film.progress?.completed??0)*100});
    else {
      const task=taskRunner.get(message.taskId);
      if (task) tasks.push({...task,status:task.status==='review'?'completed':task.status,progress:Number(task.progress?.completed??0)*100,
        result:task.proposal?{message:{role:'assistant',text:'Your editable composition preview is ready. Apply it when you want to add the exact MIDI plan to Studio.'},artifact:{title:task.proposal.plan?.brief?.title,projectId:conversation.projectId,revision:conversation.revision,taskId:task.id,taskKind:'composition',audioUrl:`/api/ai/tasks/${encodeURIComponent(task.id)}/preview.wav`,versionLabel:'Preview 1',exports:[{label:'Download preview WAV',format:'wav',filename:'cinescore-preview.wav',url:`/api/ai/tasks/${encodeURIComponent(task.id)}/preview.wav?download=1`},{label:'Download editable MIDI',format:'midi',filename:'cinescore.mid',url:`/api/ai/tasks/${encodeURIComponent(task.id)}/score.mid`}]}}:null});
    }
  }
  for (const task of tasks) if (task.status==='completed' && task.result?.message && !messages.some(message=>message.role==='assistant'&&message.taskId===task.id)) {
    messages.push({...task.result.message,id:`result-${task.id}`,conversationId:id,taskId:task.id,createdAt:task.updatedAt,
      ...(task.result.artifact?{artifact:task.result.artifact}:{}),...(task.result.cueSheet?{cueSheet:task.result.cueSheet}:{})});
  }
  messages.sort((a,b)=>String(a.createdAt).localeCompare(String(b.createdAt)));
  return {conversation,messages,tasks};
}

function methodNotAllowed(res, allow) {
  res.setHeader('Allow', allow);
  throw new HttpError(405, 'Method not allowed');
}

async function route(req, res) {
  const rawPath = req.url.split('?', 1)[0];
  if (!rawPath.startsWith('/') || rawPath.startsWith('//')) throw new HttpError(400, 'Invalid request target');
  const path = decodePath(rawPath);
  const method = req.method;

  if (path === '/api/session') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return json(res, 200, { token });
  }
  if (path === '/api/conversations') {
    if (method === 'GET') return json(res,200,{items:chatStore.list()});
    if (method !== 'POST') return methodNotAllowed(res,'GET, POST');
    requireToken(req,res);
    const input=await readProjectUpdate(req);
    check(record(input),'conversation request');
    const state=snapshot();
    return json(res,201,{conversation:chatStore.create({projectId:state.projectId,revision:state.revision,title:name(input.title)?input.title.trim().slice(0,80):'New conversation'})});
  }
  const conversationMatch=/^\/api\/conversations\/([a-f0-9-]{36})(?:\/(messages))?$/.exec(path);
  if (conversationMatch) {
    const [,conversationId,action]=conversationMatch;
    if (!action) {
      if (method!=='GET') return methodNotAllowed(res,'GET');
      return json(res,200,conversationPayload(conversationId));
    }
    if (method!=='POST') return methodNotAllowed(res,'POST');
    requireToken(req,res);
    if (!chatStore.get(conversationId)) throw new HttpError(404,'Conversation not found');
    const input=await readProjectUpdate(req);
    check(record(input)&&string(input.text??'',8000),'chat message');
    check(input.assetIds===undefined||(Array.isArray(input.assetIds)&&input.assetIds.length<=8),'message attachments');
    check(input.allowExternalProcessing===undefined||bool(input.allowExternalProcessing),'external media authorization');
    check(input.composer===undefined||(typeof input.composer==='string'&&/^[a-z][a-z0-9._-]{0,63}$/.test(input.composer)),'film composer');
    const attached=(input.assetIds??[]).map(id=>assetId.test(id??'')&&getAsset.get(id));
    if(attached.some(asset=>!asset))throw new HttpError(404,'An attached media asset is not available.');
    const video=attached.find(asset=>asset.type.startsWith('video/'));
    const audioReferences=attached.filter(asset=>asset.type.startsWith('audio/'));
    let task;
    if(video){
      const state=snapshot();
      task=filmTaskRunner.create({conversationId,request:{assetId:video.id,referenceAudioIds:audioReferences.map(asset=>asset.id),text:input.text,composer:input.composer,bpm:input.bpm,key:input.key,seed:input.seed??1,
        allowExternalProcessing:input.allowExternalProcessing===true,projectId:state.projectId,baseRevision:state.revision},idempotencyKey:input.idempotencyKey??null});
    }else{
      const priorMessage=[...chatStore.messages(conversationId)].reverse().find(message=>message.taskId&&filmTaskRunner.get(message.taskId)?.status==='completed');
      const priorFilmTask=priorMessage?filmTaskRunner.get(priorMessage.taskId):null;
      if(priorFilmTask){
        try{reviseFilmComposition(priorFilmTask.result.composition.plan,input.text,{cues:priorFilmTask.result.cueSheet.cues,seed:input.seed??1});}
        catch(error){throw new HttpError(422,error.message);}
        const state=snapshot();
        task=filmTaskRunner.create({conversationId,request:{revisionOf:priorFilmTask.id,text:input.text,seed:input.seed??1,projectId:state.projectId,baseRevision:state.revision},idempotencyKey:input.idempotencyKey??null});
      }else{
      const provider=input.provider??'deterministic-cpu';
      check(typeof provider==='string'&&/^[a-z][a-z0-9._-]{0,63}$/.test(provider),'composition provider');
      const brief={title:input.text.trim().slice(0,120)||'Untitled composition',description:input.text||'Create a cinematic music cue',duration:input.duration??30,bpm:input.bpm??100,key:input.key??'D',scale:'phrygian'};
      task=taskRunner.create({provider,baseRevision:snapshot().revision,idempotencyKey:input.idempotencyKey??null,request:{brief,profileId:'cinematic-reveal',seed:input.seed??1,sampleLimit:8,provider}});
      }
    }
    const message=chatStore.addMessage({conversationId,role:'user',text:input.text,assetIds:attached.map(asset=>asset.id),taskId:task.id});
    return json(res,202,{message,task});
  }
  if (path.startsWith('/api/film/tasks/')) {
    const exportMatch=/^\/api\/film\/tasks\/([a-f0-9-]{36})\/export$/.exec(path);
    if(exportMatch){
      if(method!=='POST')return methodNotAllowed(res,'POST');requireToken(req,res);
      const task=filmTaskRunner.get(exportMatch[1]);if(!task||task.status!=='completed'||!task.result?.preview)throw new HttpError(409,'A completed film score is required to export.');
      const input=await readProjectUpdate(req);check(record(input)&&Object.keys(input).every(key=>['format','mode'].includes(key)),'film export options');
      return deliverFilmTask(req,res,task,input.format,input.mode??'music');
    }
    const outputMatch=/^\/api\/film\/tasks\/([a-f0-9-]{36})\/(preview\.wav|score\.mid)$/.exec(path);
    if(outputMatch){
      if(method!=='GET'&&method!=='HEAD')return methodNotAllowed(res,'GET, HEAD');
      const [,id,output]=outputMatch,task=filmTaskRunner.get(id);
      if(!task||task.status!=='completed'||!task.result?.preview)throw new HttpError(404,'Score preview not found');
      const workspace=process.env.CINESCORE_MEDIA_WORKSPACE??resolve(tmpdir(),'cinescore-media');
      const file=resolve(workspace,id,output==='score.mid'?'score.mid':'score-preview.wav');
      const info=await stat(file).catch(()=>null);if(!info?.isFile()||info.size>assetLimit)throw new HttpError(404,'Score preview not found');
      if(new URL(req.url,'http://localhost').searchParams.has('download'))res.setHeader('Content-Disposition',`attachment; filename="${output==='score.mid'?'score.mid':'score-preview.wav'}"`);
      return serveFile(req,res,file,info.size,output==='score.mid'?'audio/midi':'audio/wav',true);
    }
    const match=/^\/api\/film\/tasks\/([a-f0-9-]{36})(?:\/(cancel|retry|apply|cues|map-sample))?$/.exec(path);
    if(!match)throw new HttpError(404,'Film task not found');
    const [,id,action]=match;
    if(!action){if(method!=='GET')return methodNotAllowed(res,'GET');const task=filmTaskRunner.get(id);if(!task)throw new HttpError(404,'Film task not found');return json(res,200,{...task,progress:Number(task.progress?.completed??0)*100});}
    if(method!=='POST')return methodNotAllowed(res,'POST');requireToken(req,res);
    if(action==='cues'){
      const input=await readProjectUpdate(req),task=filmTaskRunner.get(id);
      if(!task||task.status!=='completed'||!task.result?.cueSheet?.cues)throw new HttpError(409,'A completed film score is required to edit cues.');
      check(record(input)&&Array.isArray(input.cues)&&input.cues.length===task.result.cueSheet.cues.length&&input.cues.length<=128,'cue sheet');
      const original=task.result.cueSheet.cues,seen=new Set();
      const updates=input.cues.map((item,index)=>{
        check(record(item)&&typeof item.id==='string'&&typeof item.label==='string'&&item.label.trim().length>0&&item.label.length<=120&&number(item.start,0,task.result.video.metadata.durationSeconds),'cue');
        if(seen.has(item.id)||!original.some(cue=>cue.id===item.id))throw new HttpError(400,'Cue IDs must be unique and belong to this score.');seen.add(item.id);
        return {id:item.id,label:item.label.trim(),start:item.start,index};
      }).sort((a,b)=>a.start-b.start);
      const current=snapshot();
      if(task.result.artifact.versionLabel==='Applied score'&&current.projectId!==task.result.artifact.projectId)throw new HttpError(409,'Open the score project linked to this conversation before changing applied cue markers.');
      const result=structuredClone(task.result),plan=result.composition.plan,oldPlanCues=plan.brief.cuePoints;
      const cues=updates.map(update=>{const old=original.find(cue=>cue.id===update.id);return {...old,order:update.index,timeSeconds:update.start,title:update.label,source:'user-corrected',confidence:null,description:old.description};});
      const pairs=oldPlanCues.map(oldCue=>{const attached=original.find(cue=>Math.abs(cue.timeSeconds-oldCue.time)<.002&&cue.title===oldCue.name);const update=attached&&updates.find(item=>item.id===attached.id);return {before:oldCue,after:update?{name:update.label,time:update.start}:oldCue};});
      const cuePoints=pairs.map(pair=>pair.after).sort((a,b)=>a.time-b.time);
      const changed=pairs.filter(pair=>pair.before.name!==pair.after.name||pair.before.time!==pair.after.time);
      plan.brief.cuePoints=cuePoints;plan.cuePoints=cuePoints;result.cueSheet.cues=cues;
      if(result.artifact.versionLabel==='Applied score')result.composition.operations=changed.map(({before,after})=>({op:'edit_cue',id:compositionCueId(plan,before),name:after.name,time:after.time}));
      else result.composition.operations=intelligence.planToOperations(plan,{name:plan.brief.title});
      includePicture(result.composition.operations,result.video);
      if(!result.composition.operations.length)throw new HttpError(400,'No cue changes were supplied.');
      result.baseRevision=current.revision;result.artifact={...result.artifact,revision:current.revision};
      result.message={...result.message,cueSheet:{cues:cues.map(cue=>({id:cue.id,start:cue.timeSeconds,label:cue.title,treatment:cue.musicalIntent?.suggestion??'User-corrected cue'}))}};
      db.prepare('UPDATE film_task SET result_json=?,updated_at=? WHERE id=?').run(JSON.stringify(result),new Date().toISOString(),id);
      return json(res,200,{task:filmTaskRunner.get(id)});
    }
    if(action==='map-sample'){
      const input=await readProjectUpdate(req),task=filmTaskRunner.get(id);
      check(record(input)&&assetId.test(input.contentId??'')&&typeof input.trackId==='string','sample mapping selection');
      if(!task||task.status!=='completed'||!task.result?.composition?.plan)throw new HttpError(409,'A completed score is required to map a sample.');
      const recommendation=task.result.sampleMappings?.find(item=>item.trackId===input.trackId)?.recommendations?.find(item=>item.contentId===input.contentId);
      if(!recommendation)throw new HttpError(404,'That sample is not recommended for this track.');
      let assetIdValue=recommendation.assetId;
      if(!assetIdValue){if(!assetId.test(recommendation.catalogueId??''))throw new HttpError(404,'This recommendation has no importable local catalogue entry.');const imported=await sampleCatalogue.import(recommendation.catalogueId);if(!imported)throw new HttpError(404,'This sample is no longer available in the configured local catalogue.');assetIdValue=imported.id;}
      const current=snapshot();if(task.result.artifact.versionLabel==='Applied score'&&current.projectId!==task.result.artifact.projectId)throw new HttpError(409,'Open the associated Studio project before changing applied sample mappings.');
      const result=structuredClone(task.result),plan=result.composition.plan,track=plan.tracks.find(item=>item.id===input.trackId);
      if(!track)throw new HttpError(404,'Score track not found.');
      const pitchRange=recommendation.pitchRange;
      track.instrument='sample';track.sampleMap=[{asset:assetIdValue,pitch:recommendation.rootPitch,lowPitch:pitchRange?.[0]??0,highPitch:pitchRange?.[1]??127,velocityLow:0,velocityHigh:1,...(recommendation.compatibleArticulations?.[0]?{articulation:recommendation.compatibleArticulations[0]}:{})}];
      result.sampleMappings=result.sampleMappings.map(mapping=>mapping.trackId===input.trackId?{...mapping,recommendations:mapping.recommendations.map(item=>item.contentId===input.contentId?{...item,assetId:assetIdValue,requiresImport:false,zone:track.sampleMap[0]}:item)}:mapping);
      const workspace=process.env.CINESCORE_MEDIA_WORKSPACE??resolve(tmpdir(),'cinescore-media');
      const preview=await renderFilmPlan(plan,resolve(workspace,id,'score-preview.wav'));
      result.preview={...result.preview,sizeBytes:preview.sizeBytes,durationSeconds:preview.durationSeconds,sampleRate:preview.sampleRate,rms:preview.rms,peak:preview.peak,renderer:preview.renderer,limitations:preview.limitations};
      result.artifact={...result.artifact,sampleMappings:result.sampleMappings,loudnessRms:preview.rms};
      if(result.artifact.versionLabel==='Applied score')result.composition.operations=filmPlanDiffOperations(task.result.composition.plan,plan);
      else result.composition.operations=intelligence.planToOperations(plan,{name:plan.brief.title});
      includePicture(result.composition.operations,result.video);
      result.baseRevision=current.revision;result.artifact.revision=current.revision;
      result.message={...result.message,sampleMappings:result.sampleMappings};
      db.prepare('UPDATE film_task SET result_json=?,updated_at=? WHERE id=?').run(JSON.stringify(result),new Date().toISOString(),id);
      return json(res,200,{task:filmTaskRunner.get(id),asset:getAsset.get(assetIdValue)});
    }
    if(action==='apply'){
      const input=await readProjectUpdate(req),task=filmTaskRunner.get(id);
      check(record(input)&&input.approved===true&&Number.isSafeInteger(input.revision),'film score approval');
      if(!task)throw new HttpError(404,'Film task not found');
      if(task.status!=='completed'||!task.result?.composition?.operations?.length)throw new HttpError(409,'This film task has no completed score proposal to apply.');
      if(input.revision!==task.result.baseRevision||snapshot().revision!==input.revision)throw new HttpError(409,'The project changed since this score was prepared. Open the associated project and retry from its current revision.');
      await runTool('apply_edits',{revision:input.revision,label:`Apply film score: ${task.result.composition.plan.brief.title}`.slice(0,256),operations:task.result.composition.operations},'film-task');
      const current=snapshot();chatStore.updateProject(task.conversationId,current.projectId,current.revision);
      const updated=structuredClone(task.result);updated.artifact={...updated.artifact,projectId:current.projectId,revision:current.revision,versionLabel:'Applied score'};
      db.prepare('UPDATE film_task SET result_json=?,updated_at=? WHERE id=?').run(JSON.stringify(updated),new Date().toISOString(),id);
      return json(res,200,{task:filmTaskRunner.get(id),project:current});
    }
    const task=action==='cancel'?filmTaskRunner.cancel(id):filmTaskRunner.retry(id);
    if(!task)throw new HttpError(404,'Film task not found');
    return json(res,200,{...task,progress:Number(task.progress?.completed??0)*100});
  }
  if (path === '/api/project') {
    if (method === 'GET') return json(res, 200, transaction(snapshot, 'DEFERRED'));
    if (method !== 'PUT') return methodNotAllowed(res, 'GET, PUT');
    requireToken(req, res);
    const update = await readProjectUpdate(req);
    check(record(update) && Number.isSafeInteger(update.revision) && update.revision >= 0, 'revision');
    const state = transaction(() => {
      const workspace = getWorkspaceState.get();
      const projectId = update.projectId ?? workspace.active_id;
      const head = getWorkspaceProject.get(projectId);
      const expectedGlobal = update.globalRevision ?? update.revision;
      if (!head || projectId !== workspace.active_id || workspace.global_revision !== expectedGlobal) return null;
      check(name(update.label), 'label');
      check(update.actor === undefined || name(update.actor), 'actor');
      commitWorkspaceProject(projectId, update.project, update.label, update.actor);
      return snapshot();
    });
    if (!state) return json(res, 409, { ...transaction(snapshot, 'DEFERRED'), error: 'Revision conflict' });
    const event = formatProjectEvent(state);
    for (const subscriber of subscribers) sendEvent(subscriber, event);
    return json(res, 200, state);
  }
  if (path === '/api/projects') {
    if (method === 'GET') return json(res, 200, workspaceList());
    if (method !== 'POST') return methodNotAllowed(res, 'GET, POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && Number.isSafeInteger(input.globalRevision) && input.globalRevision >= 0, 'global revision');
    check(name(input.label ?? 'New project'), 'label');
    validateProject(input.project);
    const saved = transaction(() => {
      const workspace = getWorkspaceState.get();
      if (workspace.global_revision !== input.globalRevision) return null;
      if (input.currentProject !== undefined) {
        if (input.currentProjectId !== workspace.active_id || input.revision !== workspace.global_revision) return null;
        commitWorkspaceProject(workspace.active_id, input.currentProject, 'Autosave before creating project');
      }
      const latest = getWorkspaceState.get();
      const id = randomBytes(16).toString('hex');
      const revision = latest.global_revision + 1;
      const time = new Date().toISOString();
      const serialized = JSON.stringify(input.project);
      db.prepare('INSERT INTO project_workspace VALUES (?, ?, ?, ?, ?)').run(id, input.project.name, revision, serialized, time);
      db.prepare('UPDATE workspace_state SET active_id = ?, global_revision = ? WHERE singleton = 1').run(id, revision);
      updateProject.run(revision, serialized);
      addActivity.run(revision, input.label ?? 'New project', 'studio', time);
      addRevision.run(revision, serialized, input.label ?? 'New project', 'studio', time);
      return snapshot();
    });
    if (!saved) return json(res, 409, { ...transaction(snapshot, 'DEFERRED'), error: 'Revision conflict' });
    const event = formatProjectEvent(saved);
    for (const subscriber of subscribers) sendEvent(subscriber, event);
    return json(res, 201, saved);
  }
  if (path.startsWith('/api/projects/') && path.endsWith('/activate')) {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const id = path.slice('/api/projects/'.length, -'/activate'.length);
    check(/^[a-f0-9]{32}$/.test(id), 'project id');
    const input = await readProjectUpdate(req);
    check(record(input) && Number.isSafeInteger(input.globalRevision) && input.globalRevision >= 0, 'global revision');
    const switched = transaction(() => {
      const workspace = getWorkspaceState.get();
      if (workspace.global_revision !== input.globalRevision || !getWorkspaceProject.get(id)) return null;
      if (input.currentProject !== undefined) {
        if (input.currentProjectId !== workspace.active_id || !Number.isSafeInteger(input.revision)
          || input.revision !== workspace.global_revision) return null;
        commitWorkspaceProject(workspace.active_id, input.currentProject, input.label ?? 'Autosave before project switch');
      }
      const latest = getWorkspaceState.get();
      if (latest.active_id !== id) {
        const nextRevision = latest.global_revision + 1;
        db.prepare('UPDATE workspace_state SET active_id = ?, global_revision = ? WHERE singleton = 1').run(id, nextRevision);
        const target = getWorkspaceProject.get(id);
        const time = new Date().toISOString();
        const label = `Switch to ${target.name}`.slice(0, 256);
        updateProject.run(nextRevision, target.json);
        addActivity.run(nextRevision, label, 'studio', time);
        addRevision.run(nextRevision, target.json, label, 'studio', time);
      }
      return snapshot();
    });
    if (!switched) return json(res, 409, { ...transaction(snapshot, 'DEFERRED'), error: 'Revision conflict' });
    const event = formatProjectEvent(switched);
    for (const subscriber of subscribers) sendEvent(subscriber, event);
    return json(res, 200, switched);
  }
  if (path === '/api/shelf') {
    if (method === 'GET') return json(res, 200, db.prepare('SELECT name, revision FROM project_shelf ORDER BY name COLLATE NOCASE').all());
    if (method !== 'PUT') return methodNotAllowed(res, 'GET, PUT');
    requireToken(req, res);
    const entry = await readProjectUpdate(req);
    check(record(entry) && name(entry.name) && Number.isSafeInteger(entry.revision) && entry.revision >= 0, 'shelf entry');
    const label = entry.name.trim();
    const pinned = transaction(() => {
      if (!getRevision.get(entry.revision)) throw new HttpError(404, 'Project revision not found');
      db.prepare('INSERT INTO project_shelf VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET name = excluded.name, revision = excluded.revision').run(label, entry.revision);
      return { name: label, revision: entry.revision };
    });
    return json(res, 200, pinned);
  }
  if (path === '/api/history') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return json(res, 200, getHistory.all());
  }
  if (path.startsWith('/api/history/')) {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const id = path.slice('/api/history/'.length);
    const revision = Number(id);
    check(/^(?:0|[1-9]\d*)$/.test(id) && Number.isSafeInteger(revision), 'historical revision');
    const entry = getRevision.get(revision);
    if (!entry) throw new HttpError(404, 'Project revision not found');
    const { json: serialized, ...details } = entry;
    return json(res, 200, { ...details, project: JSON.parse(serialized) });
  }
  if (path === '/api/delivery') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    return deliver(req, res);
  }
  if (path === '/api/events') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const event = formatProjectEvent(transaction(snapshot, 'DEFERRED'));
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Connection': 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.once('close', () => subscribers.delete(res));
    subscribers.add(res);
    sendEvent(res, event);
    return;
  }
  if (path === '/api/assets') {
    if (method === 'GET') return json(res, 200, getAssets.all());
    if (method !== 'POST') return methodNotAllowed(res, 'GET, POST');
    requireToken(req, res);
    return json(res, 201, await importAsset(req));
  }
  if (path === '/api/intelligence/status') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return json(res, 200, intelligence.status());
  }
  if (path === '/api/intelligence/profiles') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return json(res, 200, intelligence.listProfiles());
  }
  if (path === '/api/intelligence/search') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const query = new URL(req.url, 'http://localhost').searchParams;
    const limit = Number(query.get('limit') ?? 20);
    check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'intelligence search limit');
    const offset = Number(query.get('offset') ?? 0);
    check(Number.isSafeInteger(offset) && offset >= 0 && offset <= 500, 'intelligence search offset');
    const optionalNumberParam = key => {
      if (query.get(key) === null) return undefined;
      const value = Number(query.get(key));
      check(Number.isFinite(value) && value >= 0 && value <= 86400, `intelligence search ${key}`);
      return value;
    };
    const filters = {
      instrument: query.get('instrument') ?? undefined, role: query.get('role') ?? undefined,
      family: query.get('family') ?? undefined, category: query.get('category') ?? undefined,
      license: query.get('license') ?? undefined, keyName: query.get('key') ?? undefined,
      mode: query.get('mode') ?? undefined, genre: query.get('genre') ?? undefined, scene: query.get('scene') ?? undefined,
      tag: query.get('tag') ?? undefined, tags: query.getAll('tag').filter(Boolean),
      oneShot: query.has('oneShot') ? query.get('oneShot') === 'true' : undefined,
      loop: query.has('loop') ? query.get('loop') === 'true' : undefined,
      tempoMin: optionalNumberParam('tempoMin'), tempoMax: optionalNumberParam('tempoMax'),
      minDuration: optionalNumberParam('minDuration'), maxDuration: optionalNumberParam('maxDuration'),
      referenceSampleId: query.get('referenceSampleId') ?? undefined,
    };
    for (const key of ['oneShot','loop']) if (query.has(key)) check(['true','false'].includes(query.get(key)), `intelligence search ${key}`);
    const profileId = query.get('profileId') ?? undefined;
    const context = query.get('context') ?? 'general';
    const items = intelligence.search({ text:query.get('q') ?? '', filters, profileId, context, limit, offset });
    return json(res, 200, { items, count:items.length, index:intelligence.status() });
  }
  if (path === '/api/intelligence/index') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input), 'intelligence index request');
    check(input.full === undefined || bool(input.full), 'intelligence index full');
    check(input.includeFeatures === undefined || bool(input.includeFeatures), 'intelligence index includeFeatures');
    return json(res, 202, intelligence.startIndex({ full:input.full === true, includeFeatures:input.includeFeatures !== false }));
  }
  if (path.startsWith('/api/intelligence/jobs/')) {
    const cancel = /^\/api\/intelligence\/jobs\/([0-9a-f-]{36})\/cancel$/.exec(path);
    if (cancel) {
      if (method !== 'POST') return methodNotAllowed(res, 'POST');
      requireToken(req, res);
      const job = intelligence.cancelIndex(cancel[1]);
      if (!job) throw new HttpError(404, 'Intelligence job not found');
      return json(res, 200, job);
    }
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const id = path.slice('/api/intelligence/jobs/'.length);
    check(/^[0-9a-f-]{36}$/.test(id), 'intelligence job id');
    const job = intelligence.jobStatus(id);
    if (!job) throw new HttpError(404, 'Intelligence job not found');
    return json(res, 200, job);
  }
  if (path === '/api/intelligence/plan') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && record(input.brief), 'composition brief');
    const plan = await intelligence.plan(input.brief, { profileId:input.profileId, seed:input.seed,
      preferences:input.preferences, filters:input.filters, sampleLimit:input.sampleLimit });
    return json(res, 200, { plan, operations:intelligence.planToOperations(plan), index:intelligence.status() });
  }
  if (path === '/api/intelligence/apply') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && Number.isSafeInteger(input.revision) && input.revision >= 0 && record(input.plan), 'composition application');
    const operations = intelligence.planToOperations(input.plan, { name:input.name ?? input.plan.brief?.title });
    const label = name(input.label) ? input.label.slice(0, 256) : 'Apply AI music director plan';
    return json(res, 200, await runTool('apply_edits', { revision:input.revision, label, operations }, 'studio'));
  }
  if (path === '/api/intelligence/evaluate') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && record(input.plan) && record(input.measurements), 'composition evaluation');
    return json(res, 200, intelligence.evaluate(input.plan, input.measurements, { feedback:input.feedback, iteration:input.iteration ?? 0 }));
  }
  if (path === '/api/intelligence/feedback') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && typeof input.action === 'string' && Number.isFinite(input.score), 'preference feedback');
    return json(res, 201, intelligence.feedback(input));
  }
  if (path === '/api/intelligence/preferences') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && typeof input.profileId === 'string' && record(input.feedback), 'production preference update');
    return json(res, 200, intelligence.updatePreferences(input.profileId, input.feedback));
  }
  if (path === '/api/intelligence/knowledge') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const query = new URL(req.url, 'http://localhost').searchParams;
    const limit = Number(query.get('limit') ?? 20);
    check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'musical knowledge limit');
    return json(res, 200, intelligence.searchKnowledge({ query:query.get('q') ?? undefined,
      kind:query.get('kind') ?? undefined, subject:query.get('subject') ?? undefined,
      predicate:query.get('predicate') ?? undefined, limit }));
  }
  if (path === '/api/ai/provider') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    return json(res, 200, {
      defaultProvider:'deterministic-cpu',
      engines:publicCompositionEngines({ zcodeAi:compositionProvider, modules:localCompositionEngines }),
      vision:{configured:visionProvider.configured,provider:visionProvider.configured?visionProvider.id:null,remote:visionProvider.remote,
        externalTransferRequiresConsent:true,message:visionProvider.configured?'Visual analysis uses the separately configured vision provider.':'No visual understanding is available until a vision-capable provider is configured.'},
      zcodeAi:{ configured:compositionProvider.configured,
        mode:compositionProvider.configured ? 'supervised-symbolic-adapter' : 'not-configured',
        message:compositionProvider.configured ? 'Generated notes remain a proposal until reviewed.' : 'Configure Z.ai credentials and model, or set CINESCORE_AI_PROVIDER_MODULE for a local adapter.' },
    });
  }
  if (path === '/api/ai/prepare-midi-import') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && assetId.test(input.assetId ?? ''), 'MIDI asset ID');
    check(Number.isSafeInteger(input.revision) && input.revision >= 0, 'MIDI import revision');
    if (snapshot().revision !== input.revision) throw new HttpError(409, 'Arrangement changed. Read the latest project revision and prepare this MIDI import again.');
    const asset = getAsset.get(input.assetId);
    if (!asset || asset.type !== 'audio/midi' || asset.size > 16 * 1024 * 1024) throw new HttpError(422, 'Choose a registered MIDI asset up to 16 MiB.');
    check(input.offset === undefined || (typeof input.offset === 'number' && Number.isFinite(input.offset) && input.offset >= 0 && input.offset <= 86400), 'MIDI import offset');
    check(input.sampleMappings === undefined || Array.isArray(input.sampleMappings), 'MIDI sample mappings');
    let prepared;
    try { prepared = planMidiImport(readFileSync(resolve(assetDir, asset.id)), { offset:input.offset ?? 0, mappings:input.sampleMappings ?? [] }); }
    catch (error) { throw new HttpError(422, error.message); }
    const families = [...new Set(prepared.tracks.map(track => track.instrumentFamily))];
    const sampleMatches = Object.fromEntries(families.map(family => [family, intelligence.search({ text:family, filters:{ family }, context:'composition', limit:3 })]));
    return json(res, 200, { revision:input.revision, ...prepared, sampleMatches,
      instructions:'Review track/program groups and sampleMatches. Import any chosen contentId through import_sample_candidate, add it to sampleMappings, then apply the returned operations at this exact revision.' });
  }
  if (path === '/api/ai/tasks') {
    if (method === 'GET') {
      const query = new URL(req.url, 'http://localhost').searchParams;
      const limit = Number(query.get('limit') ?? 50);
      check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'AI task limit');
      return json(res, 200, { items:taskRunner.list({ limit }) });
    }
    if (method !== 'POST') return methodNotAllowed(res, 'GET, POST');
    requireToken(req, res);
    const input = await readProjectUpdate(req);
    check(record(input) && record(input.brief), 'AI composition brief');
    const provider = input.provider ?? 'deterministic-cpu';
    check(typeof provider === 'string' && /^[a-z][a-z0-9._-]{0,63}$/.test(provider), 'AI provider');
    if (provider !== 'deterministic-cpu' && !(provider === 'zcode-ai' ? compositionProvider.configured : localCompositionEngines.get(provider)?.configured)) {
      throw new HttpError(503, `Composition engine ${provider} is not configured. Configure its local adapter in CINESCORE_COMPOSITION_ENGINE_MODULES.`);
    }
    const task = taskRunner.create({ provider, baseRevision:snapshot().revision, idempotencyKey:input.idempotencyKey ?? null,
      request:{ brief:input.brief, profileId:input.profileId ?? 'cinematic-reveal', seed:input.seed ?? 1, sampleLimit:input.sampleLimit ?? 8, provider } });
    return json(res, 202, task);
  }
  if (path.startsWith('/api/ai/tasks/')) {
    const outputMatch=/^\/api\/ai\/tasks\/([a-f0-9-]{36})\/(preview\.wav|score\.mid)$/.exec(path);
    if(outputMatch){
      if(method!=='GET'&&method!=='HEAD')return methodNotAllowed(res,'GET, HEAD');
      const [,id,output]=outputMatch,task=taskRunner.get(id);
      if(!task?.proposal?.plan||!['review','applied'].includes(task.status))throw new HttpError(404,'Composition preview not found');
      const directory=resolve(tmpdir(),'cinescore-media',`composition-${id}`);await mkdir(directory,{recursive:true,mode:0o700});
      const file=resolve(directory,output),info=await stat(file).catch(()=>null);
      if(!info?.isFile()){
        if(output==='preview.wav')await renderPlanPreview(task.proposal.plan,file);
        else await writeFile(file,Buffer.from(writeMidi(task.proposal.plan.tracks.flatMap(track=>track.notes),task.proposal.plan.brief.bpm)),{mode:0o600});
      }
      const final=await stat(file);if(final.size>assetLimit)throw new HttpError(413,'Composition preview exceeds the output limit');
      if(new URL(req.url,'http://localhost').searchParams.has('download'))res.setHeader('Content-Disposition',`attachment; filename="${output==='score.mid'?'score.mid':'score-preview.wav'}"`);
      return serveFile(req,res,file,final.size,output==='score.mid'?'audio/midi':'audio/wav',true);
    }
    const match = /^\/api\/ai\/tasks\/([0-9a-f-]{36})(?:\/(cancel|approve|retry))?$/.exec(path);
    if (!match) throw new HttpError(404, 'AI task not found');
    const [, id, action] = match;
    if (!action) {
      if (method !== 'GET') return methodNotAllowed(res, 'GET');
      const task = taskRunner.get(id);
      if (!task) throw new HttpError(404, 'AI task not found');
      return json(res, 200, task);
    }
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    if (action === 'cancel') {
      const task = taskRunner.cancel(id);
      if (!task) throw new HttpError(404, 'AI task not found');
      return json(res, 200, task);
    }
    if (action === 'retry') {
      const task = taskRunner.retry(id);
      if (!task) throw new HttpError(404, 'AI task not found');
      return json(res, 202, task);
    }
    const input = await readProjectUpdate(req);
    check(record(input), 'AI task approval');
    try {
      const task = await taskRunner.approve(id, { approved:input.approved, revision:input.revision });
      if (!task) throw new HttpError(404, 'AI task not found');
      return json(res, 200, task);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(error.message.includes('changed') || error.message.includes('revision') ? 409 : 422, error.message);
    }
  }
  if (path === '/api/sample-catalogue') {
    if (method !== 'GET') return methodNotAllowed(res, 'GET');
    const query = new URL(req.url, 'http://localhost').searchParams;
    const page = Number(query.get('page') ?? 1), limit = Number(query.get('limit') ?? 30);
    check(Number.isSafeInteger(page) && page >= 1, 'page');
    check(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100, 'limit');
    return json(res, 200, await sampleCatalogue.list({ q: query.get('q') ?? '', page, limit }));
  }
  if (path.startsWith('/api/sample-catalogue/')) {
    const match = /^\/api\/sample-catalogue\/([a-f0-9]{64})\/(preview|import)$/.exec(path);
    if (!match) throw new HttpError(404, 'Sample not found');
    const [, id, action] = match;
    if (action === 'preview') {
      if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
      const result = await sampleCatalogue.preview(id);
      if (!result) throw new HttpError(404, 'Sample not found');
      res.writeHead(200, { 'Content-Type': result.item.type, 'Content-Length': result.item.size, 'Accept-Ranges': 'none', 'Content-Security-Policy': 'sandbox' });
      if (method === 'HEAD') { await result.handle.close(); return res.end(); }
      try { return await pipeline(result.handle.createReadStream({ autoClose: false }), res); }
      finally { await result.handle.close(); }
    }
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    const imported = await sampleCatalogue.import(id);
    if (!imported) throw new HttpError(404, 'Sample not found');
    return json(res, 201, imported);
  }
  if (path === '/api/assets/restore') {
    if (method !== 'POST') return methodNotAllowed(res, 'POST');
    requireToken(req, res);
    check(req.headers['x-restore-asset'] !== undefined, 'X-Restore-Asset');
    return json(res, 200, await importAsset(req));
  }
  if (path.startsWith('/api/assets/') && path.endsWith('/picture-proxy')) {
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
    const id = path.slice('/api/assets/'.length, -'/picture-proxy'.length);
    const asset = assetId.test(id) && getAsset.get(id);
    if (!asset || !asset.type.startsWith('video/')) throw new HttpError(404, 'Picture asset not found');
    const project = transaction(() => JSON.parse(getProject.get().json), 'DEFERRED');
    if (project.video?.asset !== id) throw new HttpError(404, 'Picture proxy is only available for the active project picture');
    const source = resolve(assetDir, id);
    await (await openAssetFile(source, asset.size)).close();
    let proxy;
    try { proxy = await getPictureProxy(source, id); }
    catch (error) { throw new HttpError(error.status ?? 422, error.message); }
    res.setHeader('X-Picture-Proxy', proxy.cached ? 'cached' : 'generated');
    return serveFile(req, res, proxy.file, proxy.size, 'video/mp4');
  }
  if (path.startsWith('/api/assets/')) {
    const id = path.slice('/api/assets/'.length);
    const asset = assetId.test(id) && getAsset.get(id);
    if (!asset) throw new HttpError(404, 'Asset not found');
    if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
    return serveFile(req, res, resolve(assetDir, id), asset.size, asset.type, true);
  }
  if (path === '/api' || path.startsWith('/api/')) throw new HttpError(404, 'Not found');
  if (method !== 'GET' && method !== 'HEAD') return methodNotAllowed(res, 'GET, HEAD');
  await serveStatic(req, res, path);
}

function checkRequest(req) {
  const host = req.headers.host?.toLowerCase();
  const port = req.socket.localPort;
  const allowed = ['127.0.0.1', 'localhost'].flatMap(value => port === 80 ? [value, `${value}:80`] : [`${value}:${port}`]);
  if (!allowed.includes(host)) throw new HttpError(403, 'Host is not allowed');
  const origin = new URL(`http://${host}`).origin;
  const site = req.headers['sec-fetch-site'];
  if ((req.headers.origin !== undefined && req.headers.origin !== origin)
    || (site !== undefined && site !== 'same-origin' && site !== 'none')) {
    throw new HttpError(403, 'Origin is not allowed');
  }
}

const server = createServer(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Referrer-Policy', 'same-origin');
  try {
    checkRequest(req);
    await route(req, res);
  } catch (error) {
    if (res.destroyed) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (!req.complete) res.setHeader('Connection', 'close');
    if (error instanceof HttpError) json(res, error.status, { error: error.message });
    else {
      console.error(error);
      json(res, 500, { error: 'Internal server error' });
    }
  }
});

const port = Number(process.env.PORT ?? 4317);
if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid PORT');
server.listen(port, '127.0.0.1', () => {
  console.log(`CineScore API listening on http://127.0.0.1:${server.address().port}`);
});
