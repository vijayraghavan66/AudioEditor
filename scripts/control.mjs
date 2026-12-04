import {randomUUID} from 'node:crypto';

const num=(minimum,maximum)=>({type:'number',minimum,maximum});
const str={type:'string',minLength:1,maxLength:256}, id=str;
const bool={type:'boolean'}, time=num(0,86400), length=num(.001,86400);
const pitch={...num(0,127),type:'integer'};
const instrument={enum:['sine','triangle','square','sawtooth']};
const obj=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const spec={
 add_track:obj({id,name:str,kind:{enum:['audio','midi']},instrument},['id','name','kind']),
 mix_track:obj({track:id,gain:num(0,4),pan:num(-1,1),mute:bool,solo:bool},['track']),
 move_track:obj({track:id,index:{...num(0,4095),type:'integer'}}),
 place_audio:obj({track:id,id,name:str,asset:{type:'string',pattern:'^[0-9a-f]{64}$'},start:time,duration:length,offset:time,gain:num(0,4)},['track','asset','start','duration']),
 edit_clip:obj({track:id,id,start:time,offset:time,duration:length,gain:num(0,4),fadeIn:time,fadeOut:time},['track','id']),
 remove_clip:obj({track:id,id}),
 add_note:obj({track:id,id,pitch,start:time,duration:length,velocity:num(0,1)},['track','pitch','start','duration','velocity']),
 edit_note:obj({track:id,id,pitch,start:time,duration:length,velocity:num(0,1)},['track','id']),
 remove_note:obj({track:id,id}),
 add_cue:obj({id,name:str,time},['name','time']),
 set_loop:obj({start:time,end:time}),
 clear_loop:obj({}),
 set_session:obj({name:str,key:str,bpm:num(20,400),fps:num(1,120),master:num(0,2),duration:time},[]),
};
const revision={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
export const tools=[
 {name:'get_project',description:'Read the current arrangement, revision and activity. Always read this before editing.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'list_project_shelf',description:'List named project copies saved in the immutable revision shelf.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'save_project_copy',description:'Save a named pointer to an existing immutable project revision. Read the current project first and use its exact revision.',inputSchema:obj({name:str,revision}),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'open_project_copy',description:'Open a named project copy by checking out its immutable revision as a new revision. Ask the user for confirmation before calling this tool because it replaces the current arrangement.',inputSchema:obj({name:str,revision,approved:{const:true}}),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
 {name:'list_assets',description:'List local media by content ID. The human imports files via the Media Pool or npm run studio -- upload FILE. This bridge never reads arbitrary file paths.',inputSchema:obj({}),annotations:{readOnlyHint:true}},
 {name:'export_project',description:'Render the exact supplied revision using the studio audio engine. Saves a new file under the local exports folder; never overwrites an export. Requires local Google Chrome, and FFmpeg for MP3 or MP4.',inputSchema:obj({revision,format:{enum:['wav','mp3','stems','mp4','bundle']},range:{enum:['full','loop']},soundtrack:{enum:['music','source','combined']}},['revision','format']),annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false}},
 {name:'apply_edits',description:'Apply 1–512 operations atomically to the exact supplied revision. Committed changes appear in the browser and in Activity. On conflict, read the current project and ask or replan; do not blindly retry. Removals are non-destructive to source media; get user approval before removing clips or notes.',inputSchema:obj({revision,label:str,operations:{type:'array',minItems:1,maxItems:512,items:{oneOf:Object.entries(spec).map(([op,s])=>obj({op:{const:op},...s.properties},['op',...s.required]))}},allowRemoval:bool},['revision','label','operations']),annotations:{readOnlyHint:false,destructiveHint:true,openWorldHint:false}},
];
function validate(value,s,path){
 const fail=()=>{throw Error(`Invalid ${path}`);};
 if('const' in s&&value!==s.const)fail();
 if(s.enum&&!s.enum.includes(value))fail();
 if(s.oneOf){const match=s.oneOf.find(x=>x.properties.op.const===value?.op);if(!match)fail();validate(value,match,path);}
 if(s.type==='object'){
  if(!value||typeof value!=='object'||Array.isArray(value))fail();
  for(const key of s.required)if(!Object.hasOwn(value,key))throw Error(`Missing ${path}.${key}`);
  for(const key of Object.keys(value)){if(!Object.hasOwn(s.properties,key))fail();validate(value[key],s.properties[key],`${path}.${key}`);}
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
   case 'add_track':{const {name,kind,instrument}=fields;insert(project.tracks,{id,name,kind,clips:[],gain:1,pan:0,mute:false,solo:false,color:kind==='midi'?'#b494ce':'#79bac6',...(kind==='midi'?{notes:[],instrument:instrument??'triangle'}:{})});break;}
   case 'mix_track':Object.assign(t,fields);break;
   case 'move_track':if(fields.index>=project.tracks.length)throw Error('Track index is out of bounds');project.tracks.splice(project.tracks.indexOf(t),1);project.tracks.splice(fields.index,0,t);break;
   case 'place_audio':insert(t.clips,{id:nextId(),name:'Audio clip',offset:0,gain:1,fadeIn:0,fadeOut:0,...fields});break;
   case 'edit_clip':{const c=get(t.clips,id,'clip');Object.assign(c,fields);c.fadeIn=Math.min(c.fadeIn,c.duration);c.fadeOut=Math.min(c.fadeOut,c.duration);break;}
   case 'add_note':insert(t.notes,{id:nextId(),...fields});break;
   case 'edit_note':Object.assign(get(t.notes,id,'note'),fields);break;
   case 'remove_clip':case 'remove_note':{if(allowRemoval!==true)throw Error('Removal requires explicit allowRemoval after user approval');const items=isNote?t.notes:t.clips;items.splice(items.indexOf(get(items,id,isNote?'note':'clip')),1);break;}
   case 'add_cue':insert(project.markers,{id:nextId(),...fields});break;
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
 const assets=args.operations.some(o=>o.op==='place_audio')?await request('assets'):[];
 for(const op of args.operations)if(op.op==='place_audio'&&!assets.some(a=>a.id===op.asset&&a.type.startsWith('audio/')&&a.type!=='audio/midi'))throw Error(`Not a registered audio asset: ${op.asset}`);
 const {token}=await request('session');
 const saved=await request('project',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({revision:args.revision,project,label:args.label,actor})});
 return {revision:saved.revision,applied:args.operations.length,activity:saved.activity[0]};
}
