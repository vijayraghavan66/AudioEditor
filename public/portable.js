const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const signature=encoder.encode('CINESCORE/1\n');
const maxAsset=512*1024*1024,maxManifest=8*1024*1024;
export const projectAssetIds=q=>[...new Set([...q.tracks.flatMap(t=>[...t.clips.map(c=>c.asset),...(t.instrument==='sample'?(t.sampleMap??[]).map(z=>z.asset):[])]),q.video?.asset].filter(Boolean))];
const hex=bytes=>Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
function lengthPrefix(size){const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,size,true);return a;}
export async function exportBundle(project,assets,signal){
 const {revision,...q}=project;
 const rows=projectAssetIds(q).map(id=>{const a=assets.find(v=>v.id===id);if(!a)throw Error(`Missing asset ${id}`);return a;});
 const json=encoder.encode(JSON.stringify({project:q,assets:rows}));
 if(json.length>maxManifest)throw Error('Bundle manifest exceeds size limit');
 const parts=[signature,lengthPrefix(json.length),json];
 for(const a of rows){const response=await fetch(`/api/assets/${a.id}`,{signal});if(!response.ok)throw Error(`Cannot read ${a.name}`);const blob=await response.blob();if(blob.size!==a.size)throw Error(`Size mismatch for ${a.name}`);parts.push(blob);}
 return new Blob(parts,{type:'application/octet-stream'});
}
export async function importBundle(file,token){
 const start=signature.length+4,head=new Uint8Array(await file.slice(0,start).arrayBuffer());
 if(head.length!==start||!signature.every((v,i)=>v===head[i]))throw Error('Not a CineScore project bundle');
 const len=new DataView(head.buffer).getUint32(signature.length,true);
 if(!len||len>maxManifest||start+len>file.size)throw Error('Invalid bundle manifest length');
 const manifest=JSON.parse(decoder.decode(await file.slice(start,start+len).arrayBuffer()));
 if(!manifest.project||!Array.isArray(manifest.project.tracks)||!Array.isArray(manifest.assets))throw Error('Invalid bundle manifest');
 const expected=projectAssetIds(manifest.project),rows=manifest.assets;
 if(rows.length!==expected.length||new Set(rows.map(a=>a.id)).size!==rows.length||rows.some(a=>!expected.includes(a.id)||!(/^[0-9a-f]{64}$/.test(a.id))||!Number.isSafeInteger(a.size)||a.size<1||a.size>maxAsset||typeof a.name!=='string'||typeof a.type!=='string'))throw Error('Invalid asset manifest');
 if(start+len+rows.reduce((sum,a)=>sum+a.size,0)!==file.size)throw Error('Bundle is incomplete or has unexpected trailing data');
 let offset=start+len;
 for(const a of rows){const blob=file.slice(offset,offset+a.size);offset+=a.size;if(hex(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer()))!==a.id)throw Error(`Checksum failure: ${a.name}`);}
 offset=start+len;
 for(const a of rows){const blob=file.slice(offset,offset+a.size);offset+=a.size;const response=await fetch('/api/assets',{method:'POST',headers:{Authorization:`Bearer ${token}`,'X-Filename':encodeURIComponent(a.name),'Content-Type':a.type},body:blob});if(!response.ok)throw Error(`Cannot restore ${a.name}: ${(await response.json()).error}`);if((await response.json()).id!==a.id)throw Error(`Asset identity mismatch: ${a.name}`);}
 return manifest.project;
}
const crcTable=Uint32Array.from({length:256},(_,i)=>{for(let bit=0;bit<8;bit++)i=(i>>>1)^((i&1)?0xedb88320:0);return i;});
const checksum=async blob=>{const reader=blob.stream().getReader();let crc=0xffffffff;for(;;){const {done,value}=await reader.read();if(done)break;for(const v of value)crc=(crc>>>8)^crcTable[(crc^v)&255];}return (crc^0xffffffff)>>>0;};
export async function packFiles(files){
 if(files.length>65535)throw Error('Too many ZIP entries');
 const local=[],central=[];let offset=0,cdSize=0;
 const header=(n,s)=>{const b=new Uint8Array(n);const v=new DataView(b.buffer);v.setUint32(0,s,true);return {b,u16:(i,x)=>v.setUint16(i,x,true),u32:(i,x)=>v.setUint32(i,x,true)};};
 for(const [name,blob] of files){
  const kb=encoder.encode(name);if(kb.length>65535||offset+blob.size+kb.length+30>0xffffffff)throw Error('ZIP exceeds the 4 GB format limit');
  const crc=await checksum(blob),l=header(30,0x04034b50), c=header(46,0x02014b50);
  l.u16(4,20);l.u16(6,0x800);l.u16(12,33);l.u32(14,crc);l.u32(18,blob.size);l.u32(22,blob.size);l.u16(26,kb.length);
  c.u16(4,20);c.u16(6,20);c.u16(8,0x800);c.u16(14,33);c.u32(16,crc);c.u32(20,blob.size);c.u32(24,blob.size);c.u16(28,kb.length);c.u32(42,offset);
  local.push(l.b,kb,blob);central.push(c.b,kb);offset+=30+kb.length+blob.size;cdSize+=46+kb.length;
 }
 if(offset+cdSize+22>0xffffffff)throw Error('ZIP exceeds the 4 GB format limit');
 const end=header(22,0x06054b50);end.u16(8,files.length);end.u16(10,files.length);end.u32(12,cdSize);end.u32(16,offset);
 return new Blob([...local,...central,end.b],{type:'application/zip'});
}
