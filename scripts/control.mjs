import {randomUUID} from 'node:crypto';

const num=(minimum,maximum)=>({type:'number',minimum,maximum});
const str={type:'string',minLength:1,maxLength:256}, id=str;
const bool={type:'boolean'}, time=num(0,86400), length=num(.001,86400);
const pitch={...num(0,127),type:'integer'};
const instrument={enum:['sine','triangle','square','sawtooth','sample']};
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const freeObject={type:'object',properties:{},required:[],additionalProperties:true};
const queryText={type:'string',maxLength:256};
const sampleZone=obj({pitch,asset:{type:'string',pattern:'^[0-9a-f]{64}$'},lowPitch:pitch,highPitch:pitch,velocityLow:num(0,1),velocityHigh:num(0,1),articulation:queryText},['pitch','asset']);
const spec={
 add_track:obj({id,name:str,kind:{enum:['audio','midi']},instrument,sampleMap:{type:'array',minItems:1,maxItems:128,items:sampleZone},midiProgram:{...num(0,127),type:'integer'},midiChannel:{...num(0,15),type:'integer'},instrumentFamily:str},['id','name','kind']),
 set_midi_instrument:obj({track:id,instrument,sampleMap:{type:'array',minItems:1,maxItems:128,items:sampleZone},midiProgram:{...num(0,127),type:'integer'},midiChannel:{...num(0,15),type:'integer'},instrumentFamily:str},['track','instrument']),
 mix_track:obj({track:id,gain:num(0,4),pan:num(-1,1),mute:bool,solo:bool},['track']),
 move_track:obj({track:id,index:{...num(0,4095),type:'integer'}}),
 place_audio:obj({track:id,id,name:str,asset:{type:'string',pattern:'^[0-9a-f]{64}$'},start:time,duration:length,offset:time,gain:num(0,4)},['track','asset','start','duration']),
 edit_clip:obj({track:id,id,start:time,offset:time,duration:length,gain:num(0,4),fadeIn:time,fadeOut:time},['track','id']),
 remove_clip:obj({track:id,id}),
 add_note:obj({track:id,id,pitch,start:time,duration:length,velocity:num(0,1),articulation:queryText},['track','pitch','start','duration','velocity']),
 edit_note:obj({track:id,id,pitch,start:time,duration:length,velocity:num(0,1),articulation:queryText},['track','id']),
 transpose_notes:obj({track:id,semitones:{...num(-48,48),type:'integer'},start:time,end:time},['track','semitones']),
 remove_note:obj({track:id,id}),
 add_cue:obj({id,name:str,time},['name','time']),
 edit_cue:obj({id,name:str,time},['id']),
 set_loop:obj({start:time,end:time}),
 clear_loop:obj({}),
 set_picture:obj({asset:{type:'string',pattern:'^[0-9a-f]{64}$'},start:time,duration:length},['asset']),
 set_session:obj({name:str,key:str,bpm:num(20,400),fps:num(1,120),master:num(0,2),duration:time},[]),
};
const revision={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
export const tools=[
 {name:'get_project',description:'Read the current arrangement, revision and activity. Always read this before editing.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'list_project_shelf',description:'List named project copies saved in the immutable revision shelf.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'save_project_copy',description:'Save a named pointer to an existing immutable project revision. Read the current project first and use its exact revision.',inputSchema:obj({name:str,revision}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'open_project_copy',description:'Open a named project copy by checking out its immutable revision as a new revision. Ask the user for confirmation before calling this tool because it replaces the current arrangement.',inputSchema:obj({name:str,revision,approved:{const:true}}),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
 {name:'list_assets',description:'List local media by content ID. The human imports files via the Media Pool or npm run studio -- upload FILE. This bridge never reads arbitrary file paths.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'intelligence_status',description:'Read local sample-index coverage, database schema version, instrument count, and active indexing job. This never scans or opens source audio.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'index_sample_library',description:'Start or resume a local, cancelable-by-process sample-library index. Audio and definitions stay on this computer; only relative paths and metadata are stored. The configured root is SAMPLE_CATALOGUE_ROOT or samples/. Use full=true to rehash unchanged files.',inputSchema:obj({full:bool,includeFeatures:bool},[]),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'cancel_sample_index',description:'Stop an active local sample-index job. Completed file rows remain indexed and the next run resumes from unchanged-file fingerprints.',inputSchema:obj({jobId:{type:'string',pattern:'^[0-9a-f-]{36}$'}}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'search_samples',description:'Search the local indexed catalogue by text/tags, optional acoustic reference sample, instrument and musical filters. Results include explainable acoustic and instrument compatibility scores.',inputSchema:obj({query:queryText,referenceSampleId:{type:'string',pattern:'^[a-f0-9]{64}$'},instrument:queryText,role:queryText,family:queryText,category:queryText,license:queryText,tag:queryText,key:queryText,mode:queryText,genre:queryText,scene:queryText,tempoMin:num(0,400),tempoMax:num(0,400),minDuration:num(0,86400),maxDuration:num(0,86400),profileId:queryText,context:queryText,limit:{...num(1,100),type:'integer'},offset:{...num(0,500),type:'integer'}},[]),annotations:{readOnlyHint:true}},
 {name:'list_production_profiles',description:'List the built-in and user-saved production profiles and their musical settings.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'list_composition_engines',description:'List configured symbolic composition engines and their capabilities. Engine-generated MIDI remains a proposal until reviewed.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'import_sample_candidate',description:'Import one chosen local sample search result into the managed media pool and return its asset ID. Use this before assigning the sample to a MIDI track.',inputSchema:obj({contentId:{type:'string',pattern:'^[a-f0-9]{64}$'}}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'prepare_midi_import',description:'Analyze a registered MIDI asset and return revision-fenced track/note operations plus explainable local sample matches. Review the plan, optionally import a chosen sample match, then apply operations at the same revision.',inputSchema:obj({assetId:{type:'string',pattern:'^[a-f0-9]{64}$'},revision,offset:time,sampleMappings:{type:'array',maxItems:128,items:obj({program:{...num(0,127),type:'integer'},channel:{...num(0,15),type:'integer'},assetId:{type:'string',pattern:'^[a-f0-9]{64}$'},rootPitch:pitch})}},['assetId','revision']),annotations:{readOnlyHint:true}},
 {name:'create_composition_task',description:'Queue a supervised symbolic composition using a configured engine. This creates a persistent proposal only; it never edits the arrangement. Read the task and project revision, preview the MIDI, then ask the user before calling approve_composition_task.',inputSchema:obj({brief:{type:'object',properties:{title:queryText,description:{type:'string',maxLength:2000},duration:time,bpm:num(20,300),key:queryText,scale:queryText,tension:{type:'array',maxItems:32,items:obj({time,level:num(0,1)})},cuePoints:{type:'array',maxItems:128,items:obj({name:str,time})},indianMusic:freeObject},required:['duration'],additionalProperties:false},provider:{type:'string',pattern:'^[a-z][a-z0-9._-]{0,63}$'},profileId:queryText,seed:{type:'integer',minimum:0,maximum:4294967295},sampleLimit:{...num(0,20),type:'integer'},idempotencyKey:{type:'string',minLength:1,maxLength:128,pattern:'^[\\w.:/-]+$'}},['brief']),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'get_composition_task',description:'Read a persistent composition task and its proposal, progress, status, and revision fence.',inputSchema:obj({taskId:{type:'string',pattern:'^[0-9a-f-]{36}$'}}),annotations:{readOnlyHint:true}},
 {name:'cancel_composition_task',description:'Cancel a queued or running composition task without changing the project.',inputSchema:obj({taskId:{type:'string',pattern:'^[0-9a-f-]{36}$'}}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'retry_composition_task',description:'Retry a failed or interrupted composition task. It creates a proposal only and still requires human review before application.',inputSchema:obj({taskId:{type:'string',pattern:'^[0-9a-f-]{36}$'}}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'approve_composition_task',description:'Apply one reviewed composition proposal at its exact source revision. Ask the user for explicit approval first; stale proposals are rejected.',inputSchema:obj({taskId:{type:'string',pattern:'^[0-9a-f-]{36}$'},revision,approved:{const:true}}),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
 {name:'plan_composition',description:'Create a reproducible editable MIDI composition plan from a scene brief and local ranked sample candidates. No audio is generated or mutated; inspect the returned plan and operations, then explicitly apply operations with apply_edits after reading the current project.',inputSchema:obj({brief:{type:'object',properties:{title:queryText,description:{type:'string',maxLength:2000},duration:time,bpm:num(20,300),key:queryText,scale:queryText,tension:{type:'array',maxItems:32,items:obj({time,level:num(0,1)})},cuePoints:{type:'array',maxItems:128,items:obj({name:str,time})}},required:['duration'],additionalProperties:false},profileId:queryText,seed:{type:'integer',minimum:0,maximum:4294967295},preferences:obj({density:{enum:['more','less','increase','decrease']},intensity:{enum:['more','less','increase','decrease']}},[]),sampleLimit:{...num(0,20),type:'integer'}},['brief']),annotations:{readOnlyHint:true}},
 {name:'evaluate_composition',description:'Evaluate a plan using caller-supplied local render measurements and optional human feedback. Reports objective heuristic findings only; it cannot certify subjective listening quality.',inputSchema:obj({plan:freeObject,measurements:obj({peakDbfs:num(-120,24),silenceRatio:num(0,1),detectedBpm:num(0,400),integratedLufs:num(-120,24),durationSeconds:num(0,86400)},[]),feedback:queryText,iteration:{...num(0,100),type:'integer'}},['plan','measurements']),annotations:{readOnlyHint:true}},
 {name:'record_sample_feedback',description:'Record an explicit local like/use/dislike rating for one indexed sample in a named production context. This updates preference rankings without training a model.',inputSchema:obj({profileId:queryText,sampleId:{type:'string',pattern:'^[a-f0-9]{64}$'},context:queryText,action:{enum:['like','use','dislike','skip']},score:num(-1,1),details:freeObject},['action','score']),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'adjust_production_preferences',description:'Apply explicit bounded preference feedback to a local production profile. Supported changes are more/less density and intensity; this changes future plans only.',inputSchema:obj({profileId:queryText,density:{enum:['more','less','increase','decrease']},intensity:{enum:['more','less','increase','decrease']}},['profileId']),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'search_musical_knowledge',description:'Retrieve indexed musical facts and notes by subject, kind, predicate or text.',inputSchema:obj({query:queryText,kind:queryText,subject:queryText,predicate:queryText,limit:{...num(1,100),type:'integer'}},[]),annotations:{readOnlyHint:true}},
 {name:'export_project',description:'Render the exact supplied revision using the studio audio engine. Saves a new file under the local exports folder; never overwrites an export. Requires local Google Chrome, and FFmpeg for MP3 or MP4.',inputSchema:obj({revision,format:{enum:['wav','mp3','stems','mp4','bundle']},range:{enum:['full','loop']},soundtrack:{enum:['music','source','combined']}},['revision','format']),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'apply_edits',description:'Apply 1–512 operations atomically to the exact supplied revision, including bounded MIDI transposition by track or note-onset time range. Committed changes appear in the browser and in Activity. On conflict, read the current project and ask or replan; do not blindly retry. Removals are non-destructive to source media; get user approval before removing clips or notes.',inputSchema:obj({revision,label:str,operations:{type:'array',minItems:1,maxItems:512,items:{oneOf:Object.entries(spec).map(([op,s])=>obj({op:{const:op},...s.properties},['op',...s.required]))}},allowRemoval:bool},['revision','label','operations']),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
];
function validate(value,s,path){
 const fail=()=>{throw Error(`Invalid ${path}`);};
 if('const' in s&&value!==s.const)fail();
 if(s.enum&&!s.enum.includes(value))fail();
 if(s.oneOf){const match=s.oneOf.find(x=>x.properties.op.const===value?.op);if(!match)fail();validate(value,match,path);}
 if(s.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value))fail();
  for(const key of (s.required??[]))if(!Object.hasOwn(value,key))throw Error(`Missing ${path}.${key}`);
  for(const key of Object.keys(value)){if(!Object.hasOwn(s.properties??{},key)){if(s.additionalProperties===true)continue;fail();}validate(value[key],s.properties[key],`${path}.${key}`);}
 }
 if(s.type==='array'){if(!Array.isArray(value)||value.length<s.minItems||value.length>s.maxItems)fail();value.forEach((item,i)=>validate(item,s.items,`${path}[${i}]`));}
 if(s.type==='boolean'&&typeof value!=='boolean')fail();
 if(s.type==='string'&&(typeof value!=='string'||!value.trim()||value.length>(s.maxLength??Infinity)||(s.pattern&&!new RegExp(s.pattern).test(value))))fail();
 if(['number','integer'].includes(s.type)&&(!Number.isFinite(value)||(s.type==='integer'&&!Number.isInteger(value))||value<s.minimum||value>s.maximum))fail();
}
function apply(project,operations,allowRemoval){
 const get=(items,which,kind)=>{const item=items.find(x=>x.id===which);if(!item)throw Error(`Unknown ${kind}: ${which}`);return item;};
 const insert=(items,item)=>{if(items.some(x=>x.id===item.id))throw Error(`ID already exists: ${item.id}`);items.push(item);};
 for(const {op,track,id,...fields} of operations){
  const t=track===undefined?null:get(project.tracks,track,'track');
  const isNote=op.endsWith('_note');
  if(isNote&&t.kind!=='midi')throw Error(`${t.id} is not a MIDI track`);
  if((op.endsWith('_clip')||op==='place_audio')&&t.kind==='midi')throw Error(`${t.id} is not an audio track`);
  const nextId=()=>id??randomUUID();
  switch(op){
   case 'add_track':{const {name,kind,instrument,sampleMap,midiProgram,midiChannel,instrumentFamily}=fields;insert(project.tracks,{id,name,kind,clips:[],gain:1,pan:0,mute:false,solo:false,color:kind==='midi'?'#b494ce':'#79bac6',...(kind==='midi'?{notes:[],instrument:instrument??'triangle',...(sampleMap?{sampleMap}:{}),...(midiProgram!==undefined?{midiProgram}:{}),...(midiChannel!==undefined?{midiChannel}:{}),...(instrumentFamily?{instrumentFamily}:{})}:{})});break;}
   case 'mix_track':Object.assign(t,fields);break;
   case 'set_midi_instrument':{
    if(t.kind!=='midi')throw Error(`${t.id} is not a MIDI track`);
    const {instrument,sampleMap,midiProgram,midiChannel,instrumentFamily}=fields;
    if(instrument==='sample'&&!sampleMap&&!t.sampleMap?.length)throw Error('A sample instrument needs at least one registered sample zone');
    t.instrument=instrument;
    if(sampleMap)t.sampleMap=sampleMap;else if(instrument!=='sample'){delete t.sampleMap;delete t.sampleBank;}
    if(midiProgram!==undefined)t.midiProgram=midiProgram;
    if(midiChannel!==undefined)t.midiChannel=midiChannel;
    if(instrumentFamily!==undefined)t.instrumentFamily=instrumentFamily;
    break;
   }
   case 'move_track':if(fields.index>=project.tracks.length)throw Error('Track index is out of bounds');project.tracks.splice(project.tracks.indexOf(t),1);project.tracks.splice(fields.index,0,t);break;
   case 'place_audio':insert(t.clips,{id:nextId(),name:'Audio clip',offset:0,gain:1,fadeIn:0,fadeOut:0,...fields});break;
   case 'edit_clip':{const c=get(t.clips,id,'clip');Object.assign(c,fields);c.fadeIn=Math.min(c.fadeIn,c.duration);c.fadeOut=Math.min(c.fadeOut,c.duration);break;}
   case 'add_note':insert(t.notes,{id:nextId(),...fields});break;
   case 'edit_note':Object.assign(get(t.notes,id,'note'),fields);break;
   case 'transpose_notes':{
    const {semitones,start,end}=fields;
    if(semitones===0)throw Error('Transpose amount must not be zero');
    if((start===undefined)!==(end===undefined)||start!==undefined&&start>=end)throw Error('A note-selection range needs a start earlier than its end');
    const notes=t.notes.filter(note=>start===undefined||(note.start>=start&&note.start<end));
    if(!notes.length)throw Error('No MIDI notes match the transpose selection');
    if(notes.some(note=>note.pitch+semitones<0||note.pitch+semitones>127))throw Error('Transpose would move a MIDI note outside pitches 0–127');
    for(const note of notes)note.pitch+=semitones;
    break;
   }
   case 'remove_clip':case 'remove_note':{if(allowRemoval!==true)throw Error('Removal requires explicit allowRemoval after user approval');const items=isNote?t.notes:t.clips;items.splice(items.indexOf(get(items,id,isNote?'note':'clip')),1);break;}
   case 'add_cue':insert(project.markers,{id:nextId(),...fields});break;
   case 'edit_cue':Object.assign(get(project.markers,id,'cue'),fields);break;
   case 'set_picture':project.video={asset:fields.asset,start:fields.start??0,...(fields.duration===undefined?{}:{duration:fields.duration})};break;
   case 'set_loop':project.loop=fields;break;
   case 'clear_loop':project.loop=null;break;
   case 'set_session':Object.assign(project,fields);break;
  }
 }
 return project;
}
export async function runTool(name,args={},actor='model'){
 const tool=tools.find(t=>t.name===name);if(!tool)throw Error('Unknown CineScore command');validate(args,tool.inputSchema,'arguments');
 const port=Number(process.env.PORT??4317);if(!Number.isInteger(port)||port<=0||port>65535)throw Error('Invalid PORT');
 async function request(path,opts={}){
  let response;try{response=await fetch(`http://127.0.0.1:${port}/api/${path}`,{...opts,redirect:'error',signal:AbortSignal.timeout(15_000)});}catch{throw Error('Cannot reach CineScore Studio. Start it with npm start and check PORT.');}
  const data=await response.json();if(!response.ok)throw Error(response.status===409?`Revision conflict (current r${data.revision}). Read the project before retrying.`:data.error??`Studio returned ${response.status}`);return data;
 }
 async function authenticatedPost(path,body){
  const {token}=await request('session');
  return request(path,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
 }
 if(name==='intelligence_status')return request('intelligence/status');
 if(name==='list_production_profiles')return request('intelligence/profiles');
 if(name==='list_composition_engines')return request('ai/provider');
 if(name==='import_sample_candidate')return authenticatedPost(`sample-catalogue/${args.contentId}/import`,{});
 if(name==='prepare_midi_import')return authenticatedPost('ai/prepare-midi-import',args);
 if(name==='create_composition_task')return authenticatedPost('ai/tasks',{...args,provider:args.provider??'deterministic-cpu'});
 if(name==='get_composition_task')return request(`ai/tasks/${args.taskId}`);
 if(name==='cancel_composition_task')return authenticatedPost(`ai/tasks/${args.taskId}/cancel`,{});
 if(name==='retry_composition_task')return authenticatedPost(`ai/tasks/${args.taskId}/retry`,{});
 if(name==='approve_composition_task')return authenticatedPost(`ai/tasks/${args.taskId}/approve`,{approved:args.approved,revision:args.revision});
 if(name==='index_sample_library')return authenticatedPost('intelligence/index',args);
 if(name==='cancel_sample_index')return authenticatedPost(`intelligence/jobs/${args.jobId}/cancel`,{});
 if(name==='search_samples'){
  const params=new URLSearchParams();
  const fields={query:'q',referenceSampleId:'referenceSampleId',instrument:'instrument',role:'role',family:'family',category:'category',license:'license',tag:'tag',key:'key',mode:'mode',genre:'genre',scene:'scene',tempoMin:'tempoMin',tempoMax:'tempoMax',minDuration:'minDuration',maxDuration:'maxDuration',profileId:'profileId',context:'context',limit:'limit',offset:'offset'};
  for(const [key,param] of Object.entries(fields))if(args[key]!==undefined)params.set(param,String(args[key]));
  const suffix=params.size?`?${params}`:'';
  return request(`intelligence/search${suffix}`);
 }
 if(name==='plan_composition')return authenticatedPost('intelligence/plan',args);
 if(name==='evaluate_composition')return authenticatedPost('intelligence/evaluate',args);
 if(name==='record_sample_feedback')return authenticatedPost('intelligence/feedback',args);
 if(name==='adjust_production_preferences'){
  const {profileId,...feedback}=args;
  return authenticatedPost('intelligence/preferences',{profileId,feedback});
 }
 if(name==='search_musical_knowledge'){
  const params=new URLSearchParams();
  for(const [key,value] of Object.entries({q:args.query,kind:args.kind,subject:args.subject,predicate:args.predicate,limit:args.limit}))if(value!==undefined)params.set(key,String(value));
  return request(`intelligence/knowledge${params.size?`?${params}`:''}`);
 }
 if(name==='get_project')return request('project');
 if(name==='list_project_shelf')return request('shelf');
 if(name==='save_project_copy'){
  const state=await request('project');
  if(state.revision!==args.revision)throw Error(`Revision conflict (current r${state.revision}). Read the project before saving a copy.`);
  const {token}=await request('session');
  return request('shelf',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({name:args.name,revision:args.revision})});
 }
 if(name==='open_project_copy'){
  const entries=await request('shelf');
  const entry=entries.find(item=>item.name===args.name);
  if(!entry)throw Error(`No project copy named “${args.name}” exists on the shelf.`);
  const historic=await request(`history/${encodeURIComponent(entry.revision)}`);
  const {token}=await request('session');
  const saved=await request('project',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({revision:args.revision,project:historic.project,label:`Open shelf copy: ${entry.name}`.slice(0,256),actor})});
  return {name:entry.name,sourceRevision:entry.revision,revision:saved.revision,activity:saved.activity[0]};
 }
 if(name==='list_assets')return request('assets');
 if(name==='export_project'){
  const state=await request('project');
  if(state.revision!==args.revision)throw Error(`Revision conflict (current r${state.revision}). Read the project before retrying.`);
  const {renderRevision}=await import('./render.mjs');
  return renderRevision(`http://127.0.0.1:${port}`,args);
 }
 const state=await request('project');
 if(state.revision!==args.revision)throw Error(`Revision conflict (current r${state.revision}). Read the project before retrying.`);
 const project=apply(state.project,args.operations,args.allowRemoval);
 const needsAssets=args.operations.some(o=>o.op==='place_audio'||o.op==='set_picture'||(['add_track','set_midi_instrument'].includes(o.op)&&o.sampleMap));
 const assets=needsAssets?await request('assets'):[];
 for(const op of args.operations){
  if(op.op==='place_audio'&&!assets.some(a=>a.id===op.asset&&a.type.startsWith('audio/')&&a.type!=='audio/midi'))throw Error(`Not a registered audio asset: ${op.asset}`);
  if(op.op==='set_picture'&&!assets.some(a=>a.id===op.asset&&a.type.startsWith('video/')))throw Error(`Not a registered video asset: ${op.asset}`);
  if(['add_track','set_midi_instrument'].includes(op.op)&&op.sampleMap)for(const zone of op.sampleMap)if(!assets.some(a=>a.id===zone.asset&&a.type.startsWith('audio/')&&a.type!=='audio/midi'))throw Error(`Not a registered sample-map asset: ${zone.asset}`);
 }
 const {token}=await request('session');
 const saved=await request('project',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({revision:args.revision,project,label:args.label,actor})});
 return {revision:saved.revision,applied:args.operations.length,activity:saved.activity[0]};
}
