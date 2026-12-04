import {readFile} from 'node:fs/promises';
import {openAsBlob,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const origin=`http://127.0.0.1:${process.env.PORT||4317}`;
const libraries=['vsco-ce','vcsl'];
export async function installLibrary(){
 let total=0;
 for(const library of libraries){
  const local=await installFrom(new URL(`../samples/cinescore-starter/${library}/`,import.meta.url));
  total+=local??await installFrom(new URL(`../../assets/samples/${library}/`,import.meta.url))??0;
 }
 return total;
}
async function installFrom(dir){
 let manifest;try{manifest=JSON.parse(await readFile(new URL('manifest.json',dir),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}
 const {token}=await (await fetch(`${origin}/api/session`)).json();
 const existing=new Set((await (await fetch(`${origin}/api/assets`)).json()).map(a=>a.id));let added=0;
 for(const row of manifest.sources){
  if(existing.has(row.sha256))continue;
  if(!/^[a-zA-Z0-9_]+\.wav$/.test(row.file))throw Error('Unexpected sample filename in local manifest');
  const blob=await openAsBlob(new URL(row.file,dir),{type:'audio/wav'}), hash=createHash('sha256');
  for await(const chunk of blob.stream())hash.update(chunk);
  if(hash.digest('hex')!==row.sha256)throw Error(`Checksum mismatch: ${row.file}`);
  const res=await fetch(`${origin}/api/assets`,{method:'POST',body:blob,headers:{Authorization:`Bearer ${token}`,'X-Filename':encodeURIComponent(row.name),'Content-Type':'audio/wav'}});
  const data=await res.json();if(!res.ok||data.id!==row.sha256)throw Error(data.error??`Import failed: ${row.file}`);added++;
 }
 return added;
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===realpathSync(process.argv[1]))try{console.log(`Registered ${await installLibrary()} local samples`);}catch(e){console.error(e.message);process.exitCode=1;}
