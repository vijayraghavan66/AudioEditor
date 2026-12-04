// Synthetic test-only tones. Never presented as the missing production assets.
export function toneWav(frequency, seconds=5, amplitude=.12, rate=48000){
 const n=Math.round(seconds*rate),b=Buffer.alloc(44+n*2);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(rate,24);b.writeUInt32LE(rate*2,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(n*2,40);
 for(let i=0;i<n;i++){const t=i/rate,env=Math.min(1,t*100,(seconds-t)*100);b.writeInt16LE(Math.round(32767*amplitude*env*Math.sin(2*Math.PI*frequency*t)),44+2*i);}return b;
}
export const palette=['#e8ae70','#81b6c8','#c895bb','#9fb885','#d6847b','#aaa6e0','#6dc5ae','#d4c683','#778ed5','#d0a492'];
export async function fixture(origin,count=10,seconds=5){
 const request=async(path,opts)=>{const r=await fetch(origin+path,opts);if(!r.ok)throw Error(`${path}: ${r.status} ${await r.text()}`);return r.json();};
 const {token}=await request('/api/session');const {revision}=await request('/api/project');const tracks=[];
 for(let i=0;i<count;i++){const name=`QA tone ${String(i+1).padStart(2,'0')}`, asset=await request('/api/assets',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'audio/wav','X-Filename':encodeURIComponent(`${name}.wav`)},body:toneWav(66+i*39,seconds,.055)});
 tracks.push({id:`qa-${i}`,name,color:palette[i%palette.length],kind:'audio',gain:.8,pan:0,mute:false,solo:false,clips:[{id:`qa-clip-${i}`,asset:asset.id,name,start:0,offset:0,duration:seconds,gain:1,fadeIn:0,fadeOut:0}]});}
 return request('/api/project',{method:'PUT',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({revision,label:'Install synthetic QA fixture',project:{name:`Playback QA · ${count} synthetic tracks`,bpm:120,key:'D minor',fps:24,tracks,markers:[{id:'qa-cue',time:1,name:'QA cue'}],loop:null,master:.8,video:null,duration:seconds}})});
}
