import {mkdtemp,cp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer as createListener} from 'node:net';
import {createServer as createHttpServer} from 'node:http';
import {spawn} from 'node:child_process';
const source=fileURLToPath(new URL('../',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'cinescore-qa-'));
for(const name of ['server.mjs','sample-catalogue.mjs','picture-proxy.mjs','public','scripts/control.mjs','scripts/ai-provider.mjs','scripts/composition-engines.mjs','scripts/task-runner.mjs','scripts/film-task-runner.mjs','scripts/chat-store.mjs','scripts/vision-provider.mjs','scripts/music-preview-renderer.mjs','scripts/intelligence','migrations/intelligence'])await cp(join(source,name),join(root,name),{recursive:true});
const engineModule=join(root,'fixture-composition-engine.mjs');
await writeFile(engineModule,`export function createProvider(){return {name:'Fixture MIDI Engine',capabilities:['compose','symbolic-notes'],async generateNotes(input){return [{role:'motif',name:'Fixture engine motif',instrument:'triangle',notes:[{pitch:67,start:0,duration:0.5,velocity:0.7}]}]}}}`);
const engineCli=join(root,'fixture-composition-engine-cli.mjs');
await writeFile(engineCli,`let text='';for await(const part of process.stdin)text+=part;const input=JSON.parse(text);process.stdout.write(JSON.stringify([{role:'motif',name:'Fixture CLI motif',instrument:'triangle',notes:[{pitch:input.seed%12+60,start:0,duration:0.5,velocity:0.7}]}]));`);
const listener=createListener();await new Promise((resolve,reject)=>listener.listen(0,'127.0.0.1',resolve).once('error',reject));
const port=listener.address().port;await new Promise(r=>listener.close(r));const env={...process.env,PORT:String(port),CINESCORE_QA_RUNTIME:root,SAMPLE_CATALOGUE_ROOT:join(root,'samples'),CINESCORE_INTELLIGENCE_DB:join(root,'.runtime','intelligence.sqlite'),CINESCORE_COMPOSITION_ENGINE_MODULES:JSON.stringify({'fixture-engine':engineModule}),CINESCORE_COMPOSITION_ENGINE_COMMANDS:JSON.stringify({'fixture-cli':{command:process.execPath,args:[engineCli],cwd:root,name:'Fixture CLI Engine',capabilities:['compose','symbolic-notes']}})};
let visionFixture;
if(process.env.CINESCORE_QA_VISION_FIXTURE==='1'){
 visionFixture=createHttpServer(async(req,res)=>{let body='';for await(const part of req)body+=part;let parsed={};try{parsed=JSON.parse(body);}catch{}const prompt=parsed.messages?.[1]?.content?.find?.(item=>item.type==='text')?.text??'';const times=[...prompt.matchAll(/timestampSeconds=([0-9.]+)/g)].map(match=>Number(match[1]));const time=times[0]??0;const observation={timestampSeconds:time,scene:'Deterministic QA fixture scene',actions:['synthetic fixture observation'],emotion:'neutral',confidence:.9,evidence:'Returned by the explicitly configured synthetic QA vision fixture.',limitations:['Deterministic test fixture; not genuine visual understanding.']};const content=JSON.stringify({observations:[observation],limitations:['Deterministic QA fixture; no real scene understanding occurred.']});const response=JSON.stringify({choices:[{message:{content}}]});res.writeHead(200,{'Content-Type':'application/json','Content-Length':Buffer.byteLength(response)});res.end(response);});
 await new Promise((resolve,reject)=>visionFixture.listen(0,'127.0.0.1',resolve).once('error',reject));
 Object.assign(env,{CINESCORE_VISION_PROVIDER:'local',CINESCORE_VISION_ENDPOINT:`http://127.0.0.1:${visionFixture.address().port}/v1/chat/completions`,CINESCORE_VISION_MODEL:'deterministic-fixture'});
}
const server=spawn(process.execPath,['server.mjs'],{cwd:root,stdio:'inherit',env});
try{let ready=false;for(let i=0;i<80;i++){try{const r=await fetch(`http://127.0.0.1:${port}/api/project`);if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,120));}if(!ready)throw Error('Test server not ready');
 const cli=spawn(process.execPath,[join(source,'node_modules/playwright/cli.js'),'test',...process.argv.slice(2)],{cwd:source,stdio:'inherit',env});
 process.exitCode=await new Promise((r,j)=>cli.once('exit',code=>r(code??1)).once('error',j));
}finally{server.kill();if(visionFixture)await new Promise(resolve=>visionFixture.close(resolve));console.log(`Isolated QA runtime: ${root}`);}
