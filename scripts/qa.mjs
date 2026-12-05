import {mkdtemp,cp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:net';
import {spawn} from 'node:child_process';
const source=fileURLToPath(new URL('../',import.meta.url));
const root=await mkdtemp(join(tmpdir(),'cinescore-qa-'));
for(const name of ['server.mjs','sample-catalogue.mjs','picture-proxy.mjs','public','scripts/control.mjs','scripts/ai-provider.mjs','scripts/composition-engines.mjs','scripts/task-runner.mjs','scripts/intelligence','migrations/intelligence'])await cp(join(source,name),join(root,name),{recursive:true});
const engineModule=join(root,'fixture-composition-engine.mjs');
await writeFile(engineModule,`export function createProvider(){return {name:'Fixture MIDI Engine',capabilities:['compose','symbolic-notes'],async generateNotes(input){return [{role:'motif',name:'Fixture engine motif',instrument:'triangle',notes:[{pitch:67,start:0,duration:0.5,velocity:0.7}]}]}}}`);
const listener=createServer();await new Promise((resolve,reject)=>listener.listen(0,'127.0.0.1',resolve).once('error',reject));
const port=listener.address().port;await new Promise(r=>listener.close(r));const env={...process.env,PORT:String(port),CINESCORE_QA_RUNTIME:root,SAMPLE_CATALOGUE_ROOT:join(root,'samples'),CINESCORE_INTELLIGENCE_DB:join(root,'.runtime','intelligence.sqlite'),CINESCORE_COMPOSITION_ENGINE_MODULES:JSON.stringify({'fixture-engine':engineModule})};
const server=spawn(process.execPath,['server.mjs'],{cwd:root,stdio:'inherit',env});
try{let ready=false;for(let i=0;i<80;i++){try{const r=await fetch(`http://127.0.0.1:${port}/api/project`);if(r.ok){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,120));}if(!ready)throw Error('Test server not ready');
 const cli=spawn(process.execPath,[join(source,'node_modules/playwright/cli.js'),'test',...process.argv.slice(2)],{cwd:source,stdio:'inherit',env});
 process.exitCode=await new Promise((r,j)=>cli.once('exit',code=>r(code??1)).once('error',j));
}finally{server.kill();console.log(`Isolated QA runtime: ${root}`);}
