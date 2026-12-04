import {installLibrary} from './install-library.mjs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const origin=`http://127.0.0.1:${process.env.PORT || 4317}`;
let healthy=false;
const child=spawn(process.execPath,['server.mjs'],{cwd:root,stdio:'inherit'});
child.once('exit',code=>process.exit(code??1));
for(let i=0;i<80;i++){
  try{healthy=(await fetch(`${origin}/api/project`,{signal:AbortSignal.timeout(400)})).ok;}catch{}
  if(healthy)break;
  await new Promise(r=>setTimeout(r,150));
}
if(!healthy){console.error('CineScore did not become ready');child.kill();process.exit(1);}
await installLibrary().catch(e=>console.warn(`Starter library: ${e.message}`));
console.log(`CineScore Studio: ${origin}`);
if(process.platform==='darwin'&&!process.argv.includes('--no-open'))spawn('open',[origin],{stdio:'ignore'}).unref();
