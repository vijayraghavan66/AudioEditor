import {runTool,tools} from './control.mjs';
import {createReadStream} from 'node:fs';
import {readFile,stat} from 'node:fs/promises';
import {basename,extname} from 'node:path';
const origin=`http://127.0.0.1:${process.env.PORT||4317}`;
const [command,arg,label]=process.argv.slice(2);
const media={'.wav':'audio/wav','.mp3':'audio/mpeg','.aif':'audio/aiff','.aiff':'audio/aiff','.flac':'audio/flac','.ogg':'audio/ogg','.m4a':'audio/mp4','.mp4':'video/mp4','.mov':'video/quicktime','.webm':'video/webm','.mid':'audio/midi','.midi':'audio/midi'};
async function call(path,opts){const res=await fetch(origin+path,opts);const data=await res.json();if(!res.ok)throw Error(`${res.status}: ${JSON.stringify(data)}`);return data;}
async function main(){
 if(command==='schema')return tools;
 if(command==='apply'&&arg){let input='';if(arg==='-'){for await(const chunk of process.stdin)input+=chunk;}else input=await readFile(arg,'utf8');return runTool('apply_edits',JSON.parse(input),'model-cli');}
 if(command==='export'&&arg){
  if(!/^\d+$/.test(label??''))throw Error('Usage: npm run studio -- export FORMAT REVISION [full|loop] [music|source|combined]');
  const [range,soundtrack]=process.argv.slice(5);
  return runTool('export_project',{revision:Number(label),format:arg,...(range&&{range}),...(soundtrack&&{soundtrack})},'model-cli');
 }
 if(command==='get')return call('/api/project');
 if(command==='assets')return call('/api/assets');
 if(!['put','upload'].includes(command)||!arg)throw Error('Usage: node scripts/studio.mjs get | assets | schema | upload FILE | apply BATCH_JSON_OR_- | put VERSIONED_JSON [LABEL]');
 const {token}=await call('/api/session');
 const headers={Authorization:`Bearer ${token}`};
 if(command==='put'){const {revision,project}=JSON.parse(await readFile(arg,'utf8'));return call('/api/project',{method:'PUT',headers:{...headers,'Content-Type':'application/json'},body:JSON.stringify({revision,project,label:label??'Codex batch',actor:'codex'})});}
 const size=(await stat(arg)).size,type=media[extname(arg).toLowerCase()];if(!type)throw Error('Unsupported media extension');
 return call('/api/assets',{method:'POST',headers:{...headers,'Content-Type':type,'Content-Length':String(size),'X-Filename':encodeURIComponent(basename(arg))},body:createReadStream(arg),duplex:'half'});
}
try{console.log(JSON.stringify(await main(),null,2));}catch(e){console.error(e.message);process.exitCode=1;}
