import {mountSampleCatalogue} from './sample-catalogue.js';
import {installStudioHelp} from './studio-help.js';
import {mountProjectShelf} from './project-shelf.js';
import {scoringStarter} from './starter.js';
import {routingEditor} from './routing.js';
import {mountDelivery} from './delivery.js';
import {effectsEditor,sessionEditor} from './editor-tools.js';
import {pianoTools} from './piano-tools.js';
import {libraryTools} from './library-tools.js';
import {createPictureStrip} from './picture-tools.js';
import {Engine} from './engine.js';
import {decodeAudioAsset} from './audio-cache.js';
import {VideoSync} from './video.js';
import {parseMidi, parseMidiTracks, writeMidi} from './formats.js';
import {mountMusicDirector} from './music-director.js';
import {mountChatWorkspace} from './chat-workspace.js';
const $=id=>document.getElementById(id), uid=()=>crypto.randomUUID(), engine=new Engine();
let instrumentBanks={};
let selectedNotes=new Set(), showingDock=true;
const group=new Set(), groupKey=(t,c)=>JSON.stringify([t.id,c.id]);
const chosenClips=()=>p.tracks.flatMap(t=>t.clips.filter(c=>group.has(groupKey(t,c))||(t.id===chosen&&c.id===selection)).map(c=>({t,c})));
let p, revision=-1, activeProjectId='', token, activity=[], assets=[], chosen='', selection='', noteId='', dock='mixer', undo=[], redo=[], px=36, busy=false, ready=false, errorTimer, video, videoSync, loopRange, copied, musicDirector;
const colors=['#d9a76e','#79bac6','#b494ce','#a5bf83','#e18d82','#8c9cd6'];
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
const timeOf=(x,node)=>(x-node.getBoundingClientRect().left)/px;
const snap=t=>{const step=+ $('grid').value;return Math.max(0,step?Math.round(t/step)*step:t);};
const track=()=>p?.tracks.find(t=>t.id===chosen);
const clip=()=>track()?.clips.find(c=>c.id===selection);
const extent=()=>Math.max(p.duration??0,8,p.video?.start??0,p.loop?.end??0,...p.markers.map(m=>m.time),...p.tracks.flatMap(t=>[...t.clips.map(c=>c.start+c.duration),...(t.notes??[]).map(n=>n.start+n.duration)]));
const el=(tag,props={},...kids)=>{const n=document.createElement(tag);for(const [k,v] of Object.entries(props)){if(k==='class')n.className=v;else if(k==='text')n.textContent=v;else if(k.startsWith('on'))n.addEventListener(k.slice(2),v);else if(v!==undefined&&v!==false)n.setAttribute(k,v===true?'':v);}n.append(...kids);return n;};
const btn=(text,fn,pressed)=>el('button',{text,onclick:fn,'aria-pressed':pressed===undefined?undefined:String(pressed)});
function inform(e){console.error(e);$('notice').textContent=e.message??e;$('notice').hidden=false;clearTimeout(errorTimer);errorTimer=setTimeout(()=>$('notice').hidden=true,6500);}
async function api(path,options={}){const r=await fetch(`/api/${path}`,options);const data=await r.json();if(!r.ok)throw Error(data.error?.message??data.error??`Request failed (${r.status})`);return data;}
let chatWorkspace;
function showChat(){if($('chatRoot'))$('chatRoot').hidden=false;$('studioWorkspace').hidden=true;document.title='CineScore · Chat';}
async function showStudio(target={}){
 if(target.projectId){
  const state=await api('project');
  if(state.projectId!==target.projectId){
   const projects=await api('projects'),entry=projects.find(item=>item.id===target.projectId);
   if(!entry)return inform(Error('The project linked to this score is no longer available.'));
   if(Number.isSafeInteger(target.revision)&&entry.revision<target.revision)return inform(Error('The linked score revision is newer than this project. Refresh the conversation before opening Studio.'));
   const switched=await api(`projects/${target.projectId}/activate`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({globalRevision:state.revision})});
   if(switched.project)accept(switched);
  }
 }
 $('chatRoot').hidden=true;$('studioWorkspace').hidden=false;document.title='CineScore Studio';
 requestAnimationFrame(()=>{if(p){renderTimeline();renderDock();}});
}
function makeChatApi(){
 const headers={'Content-Type':'application/json',Authorization:`Bearer ${token}`};
 return {
  listConversations:()=>api('conversations'),
  createConversation:()=>api('conversations',{method:'POST',headers,body:'{}'}),
  loadConversation:id=>api(`conversations/${encodeURIComponent(id)}`),
  uploadAsset:file=>api('assets',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':file.type||'application/octet-stream','X-Filename':encodeURIComponent(file.name)},body:file}),
  sendMessage:(id,payload)=>api(`conversations/${encodeURIComponent(id)}/messages`,{method:'POST',headers,body:JSON.stringify(payload)}),
  cancelTask:id=>api(`film/tasks/${encodeURIComponent(id)}/cancel`,{method:'POST',headers,body:'{}'}),
  applyTask:(id,kind,revision)=>kind==='film'?api(`film/tasks/${encodeURIComponent(id)}/apply`,{method:'POST',headers,body:JSON.stringify({approved:true,revision})}):api(`ai/tasks/${encodeURIComponent(id)}/approve`,{method:'POST',headers,body:JSON.stringify({approved:true,revision})}),
  saveCueSheet:(id,cues)=>api(`film/tasks/${encodeURIComponent(id)}/cues`,{method:'POST',headers,body:JSON.stringify({cues})}),
  mapSample:(id,trackId,contentId)=>api(`film/tasks/${encodeURIComponent(id)}/map-sample`,{method:'POST',headers,body:JSON.stringify({trackId,contentId})}),
  exportFilmTask:async(id,format,mode='music')=>{const response=await fetch(`/api/film/tasks/${encodeURIComponent(id)}/export`,{method:'POST',headers,body:JSON.stringify({format,mode})});if(!response.ok){const data=await response.json().catch(()=>({}));throw Error(data.error?.message??data.error??`Export failed (${response.status})`);}return response.blob();},
  subscribe:(id,onUpdate)=>{
   let stopped=false,initialized=false,previousTasks=new Map(),knownMessages=new Set();
   const poll=async()=>{try{const data=await api(`conversations/${encodeURIComponent(id)}`);if(!initialized){for(const message of data.messages??[])knownMessages.add(message.id);for(const task of data.tasks??[])previousTasks.set(task.id,task);initialized=true;return;}for(const task of data.tasks??[]){const prior=previousTasks.get(task.id);if(JSON.stringify(prior)!==JSON.stringify(task)){previousTasks.set(task.id,task);onUpdate({type:'task',task});}}for(const message of data.messages??[])if(message.taskId&&message.role==='assistant'&&!knownMessages.has(message.id)){knownMessages.add(message.id);onUpdate({type:'artifact',message});}}catch(error){console.info(`Chat refresh unavailable (${error.name}).`);}};
   void poll();const timer=setInterval(()=>{if(!stopped)void poll();},900);
   return()=>{stopped=true;clearInterval(timer);};
  },
 };
}
musicDirector=mountMusicDirector({el,api,token:()=>token,revision:()=>revision,project:()=>p,inform,onApplied:result=>{if(result?.project&&Number.isSafeInteger(result.revision))accept(result);}});
async function refreshRestoredMedia(id){
 preview?.pause();
 peaks.delete(id);
 engine.forgetAsset(id);
 await engine.update(p);
 render();
}
function setStatus(s){$('status').textContent=s;}
function accept(data){if(data.revision<=revision)return;revision=data.revision;activeProjectId=data.projectId??activeProjectId;p=data.project;activity=data.activity??[];musicDirector?.updateProject(p,revision);const valid=chosenClips();group.clear();valid.forEach(({t,c})=>group.add(groupKey(t,c)));if(!clip()){const next=valid[0];if(next){chosen=next.t.id;selection=next.c.id;}else{selection='';if(!track()){chosen=p.tracks[0]?.id??'';noteId='';selectedNotes.clear();}}}engine.update(p).catch(inform);setStatus(`Saved · r${revision}`);render();}
async function save(next,label,mode='edit'){
 if(!p)return false;if(busy){inform('A save is still finishing. Retry this edit once the project is saved.');return false;}busy=true;const old=p;setStatus('Saving…');
 try{const data=await api('project',{method:'PUT',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({revision,project:next,label})});
 if(revision>data.revision){undo=[];redo=[];buttons();return true;}
 if(mode==='edit'){undo.push(old);if(undo.length>60)undo.shift();redo=[];}else if(mode==='undo'){undo.pop();redo.push(old);}else{redo.pop();undo.push(old);}
 accept(data);buttons();return true;
 }catch(e){inform(e);undo=[];redo=[];const latest=await api('project').catch(()=>null);if(latest)accept(latest);buttons();setStatus(`Saved · r${revision}`);return false;}finally{busy=false;}
}
function edit(label,fn){if(!p)return;const q=structuredClone(p);fn(q,q.tracks.find(t=>t.id===chosen));return save(q,label);}
function choose(t,c=''){group.clear();chosen=t;selection=c;noteId='';selectedNotes.clear();render();}
function buttons(){const c=clip();const n=chosenClips().length;$('split').disabled=!c||n>1;$('duplicate').disabled=!n;$('remove').disabled=!n&&!noteId;$('crossfade').disabled=!crossfadePair();$('selectionCount').textContent=n>1?`${n} selected`:'';$('undo').disabled=!undo.length;$('redo').disabled=!redo.length;$('loop').setAttribute('aria-pressed',String(!!p.loop));}
const worker=new Worker('/peaks.js');const peaks=new Map();let waveformCtx;worker.onmessage=({data})=>{const slot=peaks.get(data.id);if(slot){slot.levels=data.levels;document.querySelectorAll('canvas[data-asset]').forEach(c=>{if(c.dataset.asset===data.id)drawWave(c);});}};
async function analysis(id){if(peaks.has(id))return;const slot={};peaks.set(id,slot);try{waveformCtx??=new AudioContext();const b=await decodeAudioAsset(id,waveformCtx);slot.duration=b.duration;slot.rate=b.sampleRate;const pcm=b.getChannelData(0).slice();worker.postMessage({id,pcm},[pcm.buffer]);}catch(e){slot.error=true;for(const c of document.querySelectorAll('canvas[data-asset]'))if(c.dataset.asset===id)drawWave(c);inform(`Audio unavailable: ${assets.find(a=>a.id===id)?.name??id.slice(0,12)} (${e.message})`);}}
function drawWave(c){const a=peaks.get(c.dataset.asset);if(a?.error){c.parentElement.classList.add('missing');c.parentElement.title='Audio asset unavailable or not decodable';return;}if(!a?.levels)return;const w=Math.min(4096,Math.max(1,Math.round(c.clientWidth*devicePixelRatio))),h=Math.max(2,Math.round(c.clientHeight*devicePixelRatio));c.width=w;c.height=h;const x=c.getContext('2d'), offset=+c.dataset.offset,duration=+c.dataset.duration;let level=0;while(level<a.levels.length-1&&duration*a.rate/(128*2**level)>w*2)level++;const arr=a.levels[level],step=128*2**level;x.fillStyle=c.dataset.color;for(let i=0;i<w;i++){const k=Math.floor((offset+duration*i/w)*a.rate/step)*2;if(k>=arr.length)break;const lo=arr[k],hi=arr[k+1];x.fillRect(i,(1-hi)*h/2,1,Math.max(1,(hi-lo)*h/2));}}
function makeTrack(kind='audio',name){return {id:uid(),name:name||`${kind==='midi'?'Instrument':'Audio'} ${p.tracks.length+1}`,kind,color:colors[p.tracks.length%colors.length],clips:[],gain:1,pan:0,mute:false,solo:false,...(kind==='midi'?{notes:[],instrument:'triangle'}:{})};}
function addTrack(kind){group.clear();const t=makeTrack(kind);chosen=t.id;selection='';if(kind==='midi')dock='midi';return edit('Create '+kind+' track',q=>q.tracks.push(t));}
function assetClip(a,t,length){return {id:uid(),name:a.name,asset:a.id,start:t,offset:0,duration:length,gain:1,fadeIn:0,fadeOut:0};}
function onDrop(lane,t){lane.addEventListener('dragover',e=>e.preventDefault());lane.addEventListener('drop',async e=>{e.preventDefault();const at=snap(timeOf(e.clientX,lane));try{const id=e.dataTransfer.getData('application/x-cinescore-asset');if(id){const a=assets.find(x=>x.id===id);if(a)await addAsset(a,t.id,at);}else await importFiles([...e.dataTransfer.files],t.id,at);}catch(e){inform(e);}});}
function selectAudio(t,c,toggle=false,keep=false){
 const previous=chosenClips(),key=groupKey(t,c);if(toggle||keep){group.clear();previous.forEach(({t,c})=>group.add(groupKey(t,c)));}else group.clear();
 noteId='';selectedNotes.clear();chosen=t.id;
 if(toggle&&group.delete(key)){const next=previous.find(x=>group.has(groupKey(x.t,x.c)));chosen=next?.t.id??t.id;selection=next?.c.id??'';return;}
 selection=c.id;group.add(key);
}
function bindDrag(node,t,c){node.addEventListener('pointerdown',e=>{
 if(e.button!==0)return;e.stopPropagation();node.setPointerCapture(e.pointerId);
 const x=e.clientX,side=e.target.dataset.trim,w=c.duration*px,r=revision,toggle=e.shiftKey||e.metaKey||e.ctrlKey;
 const selected=chosenClips(),keep=!side&&selected.some(a=>groupKey(a.t,a.c)===groupKey(t,c));
 const moving=keep?selected:[{t,c}],keys=new Set(moving.map(a=>groupKey(a.t,a.c))),min=Math.min(...moving.map(a=>a.c.start));
 const tiles=[...$('timeline').querySelectorAll('[data-clip-key]')].filter(n=>keys.has(n.dataset.clipKey));
 const shift=dx=>Math.max(-min,snap(c.start+dx/px)-c.start);
 const move=ev=>{const dx=ev.clientX-x;if(side==='end')node.style.width=`${Math.max(4,w+dx)}px`;else if(side==='start'){node.style.transform=`translateX(${dx}px)`;node.style.width=`${Math.max(4,w-dx)}px`;}else for(const tile of tiles)tile.style.transform=`translateX(${shift(dx)*px}px)`;};
 function clean(){for(const [event,handler] of [['pointermove',move],['pointerup',end],['pointercancel',clean]])node.removeEventListener(event,handler);node.style.width=`${w}px`;for(const tile of tiles)tile.style.transform='';}
 function end(ev){clean();if(r!==revision)return;const dx=ev.clientX-x,delta=dx/px;if(Math.abs(dx)<3){selectAudio(t,c,toggle);render();return;}
  selectAudio(t,c,false,keep);edit(side?'Trim clip':`Move ${moving.length>1?'selected clips':'clip'}`,(q,tr)=>{
   if(!side){const by=shift(dx);for(const row of q.tracks)for(const d of row.clips)if(keys.has(groupKey(row,d)))d.start=Math.max(0,d.start+by);return;}
   const d=tr.clips.find(k=>k.id===c.id),max=peaks.get(c.asset)?.duration??(c.offset+c.duration),floor=Math.min(.02,c.duration);
   if(side==='end')d.duration=clamp(snap(c.start+c.duration+delta)-c.start,floor,Math.max(floor,max-c.offset));
   if(side==='start'){const edge=clamp(snap(c.start+delta),Math.max(0,c.start-c.offset),c.start+c.duration-floor);d.offset=Math.max(0,d.offset+edge-c.start);d.duration-=edge-c.start;d.start=edge;}
   d.fadeIn=Math.min(d.fadeIn,d.duration);d.fadeOut=Math.min(d.fadeOut,d.duration);
  });
 }
 node.addEventListener('pointermove',move);node.addEventListener('pointerup',end);node.addEventListener('pointercancel',clean);
});}
function crossfadePair(){const g=chosenClips();if(g.length!==2||g[0].t.id!==g[1].t.id)return null;const [a,b]=g.map(x=>x.c).sort((a,b)=>a.start-b.start);const end=a.start+a.duration,overlap=end-b.start;return a.start<b.start&&overlap>.001&&end<b.start+b.duration?{a,b,overlap,tid:g[0].t.id}:null;}
function crossfade(){const pair=crossfadePair();if(!pair)return;const {a,b,overlap,tid}=pair;edit('Crossfade overlapping clips',q=>{const cs=q.tracks.find(t=>t.id===tid).clips;cs.find(c=>c.id===a.id).fadeOut=overlap;cs.find(c=>c.id===b.id).fadeIn=overlap;});}
function render(){if(!p)return;$('project').textContent=p.name;$('meta').textContent=`${p.bpm} BPM · ${p.key} · ${p.fps} fps`;buttons();renderTimeline();renderDetails();renderDock();}
const timelineRows=new Map();let rulerNode,rulerKey='',playheadNode;
function renderTimeline(){
 const root=$('timeline'), view=$('arrangement'), width=Math.ceil((extent()+4)*px), tick=px<20?5:px<42?2:1, style=`width:${width}px;--tick:${tick*px}px`;
 root.style.position='relative';root.style.width=`${width}px`;root.style.height=`${39+(p.tracks.length+Number(!!p.video))*65}px`;
 const nextRulerKey=JSON.stringify([width,tick,p.bpm,p.fps,p.markers,p.loop,$('rulerMode').value,p.tracks.length]);
 if(!rulerNode||rulerKey!==nextRulerKey){
 rulerNode=el('div',{class:'ruler'});rulerNode.style.cssText=`position:sticky;top:0;left:0;width:${width}px;height:39px;z-index:5`;
 const head=el('div',{class:'trackhead',text:'TRACKS · '+p.tracks.length});const rulerLane=el('div',{class:'lane',style});rulerNode.append(head,rulerLane);
 for(let t=0;t<=Math.min(width/px,tick*1500);t+=tick)rulerLane.append(el('span',{class:'tick',style:`left:${t*px}px`},$('rulerMode').value==='frames'?clock(t,p.fps):`${Math.floor(t/60)}:${String(t%60).padStart(2,'0')}`,el('small',{text:`bar ${1+Math.floor(t*p.bpm/240)}`})));
 for(const m of p.markers)rulerLane.append(el('span',{class:'cue',text:m.name,style:`left:${m.time*px}px`}));if(p.loop)rulerLane.append(el('span',{class:'loop-range',style:`left:${p.loop.start*px}px;width:${(p.loop.end-p.loop.start)*px}px`}));
 rulerKey=nextRulerKey;
 }
 rulerNode.dataset.timelineRuler='';
 const rl=rulerNode.querySelector('.lane');rl.style.cssText=style;
 rl.onpointerdown=e=>{if(e.shiftKey){let a=snap(timeOf(e.clientX,rl));rl.setPointerCapture(e.pointerId);rl.addEventListener('pointerup',ev=>{let b=snap(timeOf(ev.clientX,rl));if(Math.abs(a-b)>.05){loopRange={start:Math.min(a,b),end:Math.max(a,b)};edit('Set loop region',q=>q.loop=loopRange);}}, {once:true});}else engine.seek(Math.min(extent(),Math.max(0,timeOf(e.clientX,rl))));};
 const children=[rulerNode];const rowStart=view.scrollTop, rowEnd=rowStart+view.clientHeight, first=Math.max(0,Math.floor((rowStart-39)/65)-3), last=Math.min(p.tracks.length+(p.video?1:0),Math.ceil((rowEnd-39)/65)+3);
 let rowIndex=0;
 if(p.video){const key='picture',top=39+rowIndex++*65;if(rowIndex-1>=first&&rowIndex-1<last){let row=timelineRows.get(key),sig=JSON.stringify([p.video,px,assets.find(a=>a.id===p.video.asset)]);if(!row){row=el('div',{class:'track-row'});timelineRows.set(key,row);row.append(el('div',{class:'trackhead',text:'PICTURE'}),el('div',{class:'lane'}));row.dataset.sig='';}if(row.dataset.sig!==sig){const lane=row.children[1];lane.replaceChildren();lane.style.cssText=style;createPictureStrip(assets.find(a=>a.id===p.video.asset)??{id:p.video.asset},{el:lane,onSeek:t=>engine.seek(t),start:p.video.start,px,duration:p.video.duration});row.dataset.sig=sig;}row.style.cssText=`position:absolute;top:${top}px;height:65px;width:${width}px`;children.push(row);}}
 if(!p.tracks.length)children.push(el('div',{class:'empty start-empty'},el('strong',{text:'Start a scoring session'}),el('p',{text:'Import stems, MIDI or a picture. You can also drop them here or explore an editable synthetic cue.'}),el('div',{class:'starter-actions'},btn('Import media',()=>$('files').click()),btn('Open project bundle',()=>delivery.importButton.querySelector('input').click()),...(!p.video&&!p.markers.length?[btn('Load synthetic starter',createStarter)]:[]))));
 const left=Math.max(0,view.scrollLeft-(view.querySelector('.trackhead')?.clientWidth??164)-width*.15),right=view.scrollLeft+view.clientWidth+width*.15;
 for(const [i,t] of p.tracks.entries()){
 const idx=rowIndex++,top=39+idx*65;if(idx<first||idx>=last)continue;
 const key=t.id;let row=timelineRows.get(key);if(!row){row=el('div',{class:'track-row'});timelineRows.set(key,row);row.append(el('div'),el('div'));row.dataset.sig='';}
 const visible=t.clips.filter(c=>c.start+c.duration>=left/px&&c.start<=right/px);
 const sig=JSON.stringify([i,t.name,t.kind,t.color,t.mute,t.solo,t.id===chosen,px,width,visible.map(c=>[c,(chosen===t.id&&selection===c.id)||group.has(groupKey(t,c))]),t.notes]);
 if(row.dataset.sig!==sig){
 const head=el('div',{class:`trackhead${t.id===chosen?' selected':''}`,style:`border-left:3px solid ${t.color}`,onclick:()=>choose(t.id)},el('strong',{text:`${String(i+1).padStart(2,'0')}  ${t.name}`,title:t.name}),el('div',{class:'row-buttons'}, ...[['M','mute'],['S','solo']].map(([txt,key])=>btn(txt,e=>{e.stopPropagation();mix(t.id,key,!t[key]);},t[key])),el('small',{text:t.kind==='midi'?'LIVE MIDI':'AUDIO'})));
 const lane=el('div',{class:'lane',style,onclick:e=>{if(e.target===lane)choose(t.id);}});onDrop(lane,t);
 if(t.kind==='midi'&&t.notes?.length){const first=Math.min(...t.notes.map(n=>n.start));const last=Math.max(...t.notes.map(n=>n.start+n.duration));const tile=el('div',{class:'clip midi-clip',style:`left:${first*px}px;width:${Math.max(24,(last-first)*px)}px;--track:${t.color}`,onclick:()=>{dock='midi';choose(t.id);}},el('span',{text:`${t.notes.length} MIDI notes`}));for(const n of t.notes)tile.append(el('i',{style:`left:${(n.start-first)*px}px;top:${19+(83-clamp(n.pitch,48,83))*.9}px;width:${Math.max(2,n.duration*px)}px`}));lane.append(tile);}
 for(const c of visible){const node=el('div',{class:`clip${(chosen===t.id&&selection===c.id)||group.has(groupKey(t,c))?' selected':''}`,tabindex:'0','aria-label':c.name,'data-clip-key':groupKey(t,c),onkeydown:e=>{if(e.key==='Enter'){e.preventDefault();selectAudio(t,c,e.shiftKey||e.metaKey||e.ctrlKey);render();[...$('timeline').querySelectorAll('[data-clip-key]')].find(n=>n.dataset.clipKey===groupKey(t,c))?.focus();}},style:`left:${c.start*px}px;width:${Math.max(3,c.duration*px)}px;--track:${t.color}`,title:c.name},el('span',{text:c.name}),el('canvas',{class:'wave','data-asset':c.asset,'data-offset':c.offset,'data-duration':c.duration,'data-color':t.color}),el('i',{class:'trim','data-trim':'start'}),el('i',{class:'trim end','data-trim':'end'}));bindDrag(node,t,c);lane.append(node);if(!peaks.has(c.asset))analysis(c.asset);}
 row.replaceChildren(head,lane);row.dataset.sig=sig;}const position=`position:absolute;top:${top}px;height:65px;width:${width}px`;if(row.getAttribute('style')!==position)row.setAttribute('style',position);children.push(row);}
 const current=new Set(children);for(const [key,row] of timelineRows)if(!current.has(row))timelineRows.delete(key);
 playheadNode??=el('div',{class:'playhead',id:'playhead'});playheadNode.style.height=`${39+(p.tracks.length+Number(!!p.video))*65}px`;children.push(playheadNode);const wanted=new Set(children);for(const node of [...root.children])if(!wanted.has(node))node.remove();children.forEach((node,i)=>{if(root.children[i]!==node)root.insertBefore(node,root.children[i]??null);});requestAnimationFrame(()=>root.querySelectorAll('canvas').forEach(drawWave));
}
function mix(id,key,value){return edit(`Set ${key}`,q=>{const t=q.tracks.find(t=>t.id===id);if(t)t[key]=value;});}
function field(label,value,fn,attrs={}){return el('label',{},label,el('input',{type:'number',value,step:'.01',onchange:e=>{const v=e.target.valueAsNumber;if(Number.isFinite(v))fn(clamp(v,+(attrs.min??-1e6),+(attrs.max??1e6)));},...attrs}));}
function selectField(label,value,values,fn){const s=el('select',{onchange:e=>fn(e.target.value)},...values.map(v=>el('option',{value:v,text:v,selected:v===value})));return el('label',{},label,s);}
function renderDetails(){const box=$('details'), t=track(),c=clip();if(!t){box.replaceChildren(el('p',{class:'empty',text:'Select a track or clip.'}));return;}const kids=[el('h3',{text:c?.name??t.name}),el('label',{},'Track name',el('input',{type:'text',value:t.name,onchange:e=>mix(t.id,'name',e.target.value.trim()||t.name)})),field('Track gain',t.gain,v=>mix(t.id,'gain',v),{min:0,max:2}),field('Pan',t.pan,v=>mix(t.id,'pan',v),{min:-1,max:1}),el('label',{},'Color',el('input',{type:'color',value:t.color,onchange:e=>mix(t.id,'color',e.target.value)}))];
 if(c)for(const [name,key,min,max] of [['Position','start',0,36000],['Gain','gain',0,4],['Fade in','fadeIn',0,c.duration],['Fade out','fadeOut',0,c.duration]])kids.push(field(name,c[key],v=>edit(`Set clip ${name}`,(q,tr)=>tr.clips.find(x=>x.id===c.id)[key]=v),{min,max}));
 const index=p.tracks.indexOf(t);kids.push(el('div',{class:'row-buttons'},btn('Move ↑',()=>reorder(index,-1)),btn('Move ↓',()=>reorder(index,1))));
 if(t.kind==='midi'){
 const rows=[['sine','Sine'],['triangle','Triangle'],['square','Square'],['sawtooth','Sawtooth']];
 const available=Object.entries(instrumentBanks).filter(([,zones])=>zones.every(z=>assets.some(a=>a.id===z.asset)));
 const bankLabels={piano:'VSCO Upright Piano',percussion:'VSCO Bass Drum / Anvil',frameDrum:'VCSL Frame Drum',gong:'VCSL Gong',marimba:'VCSL Marimba',timpani:'VCSL Timpani'};
 for(const [bank] of available)rows.push([bank,bankLabels[bank]??bank]);
 if(t.instrument==='sample'&&!available.some(([bank])=>bank===t.sampleBank))rows.push(['sample','Imported sample map']);
 const which=t.instrument==='sample'?(available.some(([bank])=>bank===t.sampleBank)?t.sampleBank:'sample'):t.instrument;
 kids.push(el('label',{},'Instrument',el('select',{onchange:e=>{const value=e.target.value;edit('Assign instrument',(q,tr)=>{if(instrumentBanks[value]){tr.instrument='sample';tr.sampleBank=value;tr.sampleMap=instrumentBanks[value];}else if(value!=='sample'){tr.instrument=value;delete tr.sampleMap;delete tr.sampleBank;}});}},...rows.map(([value,text])=>el('option',{value,text,selected:which===value})))));
 }
 const presets={Off:[], 'Dialogue space':[{type:'highpass',frequency:100},{type:'eq',mid:-4,midFrequency:1800}], 'Dark room':[{type:'lowpass',frequency:3200},{type:'reverb',seconds:1.2,mix:.16}], 'Punch control':[{type:'compressor',threshold:-17,ratio:3,attack:.012,release:.18}], 'Tempo echo':[{type:'delay',time:30/p.bpm,feedback:.22,mix:.22}]};
 kids.push(el('div',{class:'section-title',text:'TRACK EFFECTS'}));const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);const chain=Array.isArray(t.fx)?t.fx:[];const current=Object.keys(presets).find(k=>equal(presets[k],chain))??'Custom';kids.push(selectField('Preset',current,current==='Custom'?[...Object.keys(presets),'Custom']:Object.keys(presets),v=>{if(presets[v])mix(t.id,'fx',presets[v]);}));kids.push(effectsEditor({el,btn,field,chain,apply:fx=>mix(t.id,'fx',fx)}));

 kids.push(routingEditor({el,btn,field,p,t,edit,mix,uid,time:()=>engine.time}));
 kids.push(btn('Delete track',()=>{if(confirm(`Remove ${t.name} from the arrangement? Source media stays in the Media Pool.`))edit('Remove track',q=>{q.tracks=q.tracks.filter(a=>a.id!==t.id);q.tracks.forEach(a=>{if(a.duck?.source===t.id)a.duck=null;});});}));
 box.replaceChildren(...kids);
}
function reorder(i,dir){if(i+dir<0||i+dir>=p.tracks.length)return;edit('Reorder tracks',q=>{const [t]=q.tracks.splice(i,1);q.tracks.splice(i+dir,0,t);});}
function range(label,value,min,max,fn){return el('label',{},label,el('input',{type:'range',value,min,max,step:.01,'aria-label':label,onchange:e=>fn(+e.target.value)}));}
function renderDock(){if(!p)return;if(dock!=='video')video?.pause();document.querySelectorAll('[data-dock]').forEach(n=>n.setAttribute('aria-pressed',String(n.dataset.dock===dock)));const box=$('dock');
 if(dock==='mixer'){const list=el('div',{class:'mixer'});for(const t of p.tracks)list.append(el('div',{class:'channel',style:`border-top:2px solid ${t.color}`},el('strong',{text:t.name,title:t.name}),el('meter',{min:0,max:1,value:0,'data-track-meter':t.id,'aria-label':`${t.name} peak`}),range('Gain',t.gain,0,2,v=>mix(t.id,'gain',v)),range('Pan',t.pan,-1,1,v=>mix(t.id,'pan',v)),el('div',{class:'row-buttons'},btn('Mute',()=>mix(t.id,'mute',!t.mute),t.mute),btn('Solo',()=>mix(t.id,'solo',!t.solo),t.solo))));list.append(el('div',{class:'channel'},el('strong',{text:'MASTER'}),range('Master gain',p.master,0,2,v=>edit('Set master gain',q=>q.master=v))));box.replaceChildren(list);}
 if(dock==='midi')renderPiano(box);
 if(dock==='music')box.replaceChildren(musicDirector.element);
 if(dock==='activity')box.replaceChildren(el('div',{class:'activity'},...activity.map(a=>el('div',{text:`r${a.revision??'—'} · ${a.label??a.action??a.event??'Project changed'}`},el('small',{class:'activity-actor',text:a.actor??'studio'})))));
 if(dock==='video'){if(p.video){if(video?.dataset.asset!==p.video.asset){video=el('video',{class:'picture','data-asset':p.video.asset,muted:true,playsinline:true});videoSync=new VideoSync(video);}box.replaceChildren(el('div',{class:'video-tools'},btn('◀ Frame',()=>frame(-1)),btn('Frame ▶',()=>frame(1)),btn('Fullscreen',()=>video.requestFullscreen?.()),btn('Source audio',e=>{const active=video.muted;videoSync.setMode(active?'source':'mute');e.currentTarget.setAttribute('aria-pressed',String(active));},!video.muted),btn('Extract source audio',e=>extractDialogue(e.currentTarget)),btn('Remove picture',()=>edit('Remove picture',q=>q.video=null))),video);}else box.replaceChildren(el('div',{class:'empty',text:'Import a browser-playable local video to score against picture.'}));}
}
async function extractDialogue(button){
 const picture=p.video;if(!picture)return;const initial=revision;button.disabled=true;
 try{
  const result=await fetch(`/api/delivery?format=wav&mode=source&asset=${picture.asset}`,{method:'POST',headers:{Authorization:`Bearer ${token}`}});
  if(!result.ok)throw Error((await result.json()).error);
  const asset=await api('assets',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'audio/wav','X-Filename':'Picture%20source%20audio.wav'},body:await result.blob()});
  if(revision!==initial)throw Error('The arrangement changed during extraction. The source audio is in the Media Pool.');
  await refreshAssets();if(revision!==initial)throw Error('The arrangement changed. Add the extracted audio from the Media Pool.');
  await addAsset(asset,null,picture.start);
 }catch(error){inform(error);}finally{button.disabled=false;}
}
function frame(dir){engine.pause();engine.seek(videoSync?.stepFrame(p,engine.time,dir)??Math.max(0,(Math.round(engine.time*p.fps)+dir)/p.fps));}
function renderPiano(box){const t=track();if(t?.kind!=='midi'){box.replaceChildren(el('div',{class:'empty',text:'Select a live MIDI track or create one. Double-click the grid to add a note.'}));return;}
 const scale=72, base=Math.min(127,Math.max(83,...t.notes.map(n=>n.pitch))), min=Math.max(0,Math.min(48,...t.notes.map(n=>n.pitch))), row=6,n=t.notes.find(x=>x.id===noteId);
 const advanced=pianoTools({p,t,edit,el,btn,engine,getSelected:()=>selectedNotes,setSelected:ids=>{selectedNotes=new Set(ids);noteId=selectedNotes.values().next().value??'';renderDock();},uid});const grid=el('div',{class:'piano',style:`width:${extent()*scale}px;height:${(base-min+1)*row}px`,ondblclick:e=>{if(e.target!==grid)return;const b=grid.getBoundingClientRect();const note={id:uid(),pitch:clamp(base-Math.floor((e.clientY-b.top)/row),min,base),start:snap((e.clientX-b.left)/scale),duration:.25,velocity:.72};noteId=note.id;selectedNotes=new Set([note.id]);void advanced.previewNote(note);edit('Add MIDI note',(q,tr)=>tr.notes.push(note));}});
 for(const k of t.notes){const node=el('button',{class:`note${selectedNotes.has(k.id)?' selected':''}`,title:`MIDI ${k.pitch}`,style:`left:${k.start*scale}px;top:${(base-k.pitch)*row}px;width:${k.duration*scale}px`,onpointerdown:e=>{if(e.button!==0)return;const x=e.clientX,y=e.clientY,resize=e.offsetX>=node.offsetWidth-4;node.setPointerCapture(e.pointerId);node.addEventListener('pointerup',ev=>{if(ev.shiftKey){if(selectedNotes.has(k.id))selectedNotes.delete(k.id);else selectedNotes.add(k.id);}else selectedNotes=new Set([k.id]);noteId=selectedNotes.has(k.id)?k.id:(selectedNotes.values().next().value??'');if(Math.abs(ev.clientX-x)+Math.abs(ev.clientY-y)<3){void advanced.previewNote(k);renderDock();return;}edit('Edit MIDI note',(q,tr)=>{const z=tr.notes.find(a=>a.id===k.id);if(resize)z.duration=Math.max(.04,k.duration+(ev.clientX-x)/scale);else{z.start=snap(k.start+(ev.clientX-x)/scale);z.pitch=clamp(k.pitch-Math.round((ev.clientY-y)/row),0,127);}});},{once:true});}});grid.append(node);}
 const editNote=(key,v)=>edit('Edit MIDI '+key,(q,tr)=>tr.notes.find(a=>a.id===noteId)[key]=v);
 const tools=el('div',{class:'piano-tools'},el('strong',{text:t.name}),btn('Export MIDI',()=>download(writeMidi(t.notes,p.bpm),`${t.name}.mid`)));
 if(n)tools.append(field('Pitch',n.pitch,v=>editNote('pitch',Math.round(v)),{min:0,max:127,step:1}),field('Velocity',n.velocity,v=>editNote('velocity',v),{min:0,max:1}),field('Length',n.duration,v=>editNote('duration',v),{min:.01,max:3600}),btn('Delete note',()=>edit('Delete MIDI note',(q,tr)=>tr.notes=tr.notes.filter(a=>a.id!==noteId))));const highlight=()=>{const stripes=[];for(let pitch=base;pitch>=min;pitch--){const y=(base-pitch)*row;stripes.push(`${advanced.isInScale(pitch)?'#ffffff0d':'#0000001b'} ${y}px ${y+row}px`);}grid.style.backgroundImage=`linear-gradient(${stripes.join(',')}),repeating-linear-gradient(90deg,#434b58 0 1px,transparent 1px ${scale*60/p.bpm}px)`;};highlight();advanced.addEventListener('piano-scale-change',highlight);box.replaceChildren(tools,advanced,grid);
}
function split(){const c=clip(),at=engine.time;if(chosenClips().length>1||!c||at<=c.start+.02||at>=c.start+c.duration-.02)return inform('Place the playhead inside the selected clip.');edit('Split clip',(q,t)=>{const i=t.clips.findIndex(x=>x.id===c.id),d=t.clips[i],first=at-d.start,second=d.duration-first;const right={...d,id:uid(),start:at,offset:d.offset+first,duration:second,fadeIn:0,fadeOut:Math.min(second,d.fadeOut)};d.duration=first;d.fadeIn=Math.min(first,d.fadeIn);d.fadeOut=0;t.clips.splice(i+1,0,right);});}
function span(items){return [Math.min(...items.map(x=>x.c.start)),Math.max(...items.map(x=>x.c.start+x.c.duration))];}
function dupe(){const items=chosenClips();if(!items.length)return;const [a,b]=span(items);edit('Duplicate clips',q=>items.forEach(({t,c})=>q.tracks.find(x=>x.id===t.id).clips.push({...c,id:uid(),start:c.start+b-a})));}
function remove(){if(dock==='midi'&&noteId&&track()?.kind==='midi'){const ids=new Set(selectedNotes.size?selectedNotes:[noteId]);noteId='';selectedNotes.clear();return edit('Delete MIDI notes',(q,t)=>t.notes=t.notes.filter(n=>!ids.has(n.id)));}const keys=new Set(chosenClips().map(({t,c})=>groupKey(t,c)));if(keys.size)edit('Delete clips',q=>q.tracks.forEach(t=>t.clips=t.clips.filter(c=>!keys.has(groupKey(t,c)))));}

function download(data,name,type='application/octet-stream'){const file=data instanceof Blob?data:new Blob([data],{type});const url=URL.createObjectURL(file);const a=el('a',{href:url,download:name});a.click();setTimeout(()=>URL.revokeObjectURL(url),2000);}
async function refreshAssets(){assets=await api('assets');renderAssets();}
let preview;
const library=libraryTools({el,btn,assets:()=>assets,refresh:renderAssets,inform});$('assets').before(btn('Browse local samples',mountSampleCatalogue({el,inform,place:async asset=>{await refreshAssets();await addAsset(asset,track()?.id,engine.time);}})),library.controls);
function renderAssets(){const query=$('search').value;$('assets').replaceChildren(...library.filter(query).map(a=>el('button',{class:'asset',text:a.name,title:'Click to preview · double-click to add at playhead',draggable:true,ondragstart:e=>e.dataTransfer.setData('application/x-cinescore-asset',a.id),onclick:()=>{if(a.type.startsWith('audio/')&&!/\.midi?$/i.test(a.name)){preview?.pause();preview=new Audio(`/api/assets/${a.id}`);preview.volume=.55;preview.play().catch(inform);}},ondblclick:()=>{preview?.pause();addAsset(a,chosen,engine.time).catch(inform);}})));}
function fileType(file){const map={wav:'audio/wav',mp3:'audio/mpeg',aiff:'audio/aiff',aif:'audio/aiff',flac:'audio/flac',ogg:'audio/ogg',m4a:'audio/mp4',mp4:'video/mp4',mov:'video/quicktime',webm:'video/webm',mid:'audio/midi',midi:'audio/midi'};return map[file.name.split('.').pop().toLowerCase()]??file.type??'';}
async function addAsset(a,id,at){
 if(/\.midi?$/i.test(a.name)||a.type==='audio/midi'){
  const response=await fetch(`/api/assets/${a.id}`), groups=parseMidiTracks(await response.arrayBuffer());
  if(!groups.length||groups.every(part=>!part.notes.length))throw Error('The MIDI file contains no complete note events.');
  const noteCount=groups.reduce((sum,part)=>sum+part.notes.length,0);
  if(groups.length>64||noteCount>60000)throw Error('This MIDI exceeds the import limit of 64 program parts or 60,000 notes. Split the file into smaller sections.');
  const sampleAssets=new Map();let mapped=0;
  const imported=await Promise.all(groups.map(async part=>{
   const partName=`${part.trackName} · ${part.family} · ch ${part.channel+1}`;
   const t=makeTrack('midi',partName);t.sourceMidiProgram=part.program;t.sourceMidiChannel=part.channel;t.instrumentFamily=part.family;
   t.notes=part.notes.map(note=>({...note,id:uid(),start:note.start+at}));
   if(part.family!=='Percussive'){
    try{
     let sampleTask=sampleAssets.get(part.family);
     if(!sampleTask){
      const params=new URLSearchParams({family:part.family,limit:'1',context:'composition'});
      sampleTask=(async()=>{const result=await api(`intelligence/search?${params}`);const candidate=result.items?.find(item=>/^[a-f0-9]{64}$/.test(item.contentId??''));return candidate?api(`sample-catalogue/${candidate.contentId}/import`,{method:'POST',headers:{Authorization:`Bearer ${token}`}}):null;})();
      sampleAssets.set(part.family,sampleTask);
     }
     const sample=await sampleTask;
     if(sample?.id){t.instrument='sample';t.sampleMap=[{pitch:60,asset:sample.id}];mapped++;}
    }catch(error){console.info(`No indexed ${part.family} sample mapping available (${error?.name??'Error'}).`);}
   }
   if(t.instrument!=='sample')t.instrument=['Bass','Synth lead','Brass'].includes(part.family)?'sawtooth':['Strings','Ensemble','Pipe'].includes(part.family)?'triangle':part.family==='Percussive'?'square':'sine';
   return t;
  }));
  chosen=imported[0].id;selection='';dock='midi';
  await edit('Import MIDI with instrument mapping',q=>{q.tracks.push(...imported);q.duration=Math.max(q.duration,...imported.flatMap(track=>track.notes.map(note=>note.start+note.duration)));});
  const mappedLabel=mapped?`${mapped} part${mapped===1?'':'s'} mapped to local samples`:'no local sample matches yet';
  setStatus(`Imported ${imported.length} MIDI part${imported.length===1?'':'s'} · ${mappedLabel} · r${revision}`);
  await refreshAssets();return;
 }
 if(a.type.startsWith('video/')){const media=el('video',{preload:'metadata',src:`/api/assets/${a.id}`});const duration=await new Promise((resolve,reject)=>{const id=setTimeout(()=>reject(Error('Picture metadata timed out')),8000);media.onloadedmetadata=()=>{clearTimeout(id);resolve(media.duration);};media.onerror=()=>{clearTimeout(id);reject(Error('This browser cannot decode the imported picture'));};});dock='video';await edit('Import picture',q=>{q.video={asset:a.id,start:at,...(Number.isFinite(duration)?{duration}: {})};if(Number.isFinite(duration))q.duration=Math.max(q.duration,at+duration);});return;}
 waveformCtx??=new AudioContext();const decoded=await decodeAudioAsset(a.id,waveformCtx);const c=assetClip(a,at,decoded.duration);const target=p.tracks.find(t=>t.id===id&&t.kind!=='midi');const t=target??makeTrack('audio',a.name);selectAudio(t,c);await edit('Place audio clip',q=>{const row=q.tracks.find(x=>x.id===t.id);if(row)row.clips.push(c);else q.tracks.push({...t,clips:[c]});});
}
async function importFiles(files,id,at=0){for(const f of files){const asset=await api('assets',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':fileType(f),'X-Filename':encodeURIComponent(f.name)},body:f});await refreshAssets();await addAsset(asset,id,at);}}
function togglePlay(){if(!ready)return;if(engine.playing)engine.pause();else engine.play().catch(inform);}
function clock(t,fps){const total=Math.floor(Math.max(0,t)*fps+1e-8);const nominal=Math.round(fps);const f=total%nominal;const frames=Math.floor(total/nominal);return [Math.floor(frames/3600),Math.floor(frames/60)%60,frames%60,f].map(n=>String(n).padStart(2,'0')).join(':');}
let lastClock='', lastPlaying=false, samples=0, peakSeen=0;
function animate(){requestAnimationFrame(animate);if(!p)return;const t=engine.time, playing=engine.playing, tc=clock(t,p.fps);if(tc!==lastClock){$('timecode').textContent=tc;lastClock=tc;}const ph=$('playhead');if(ph)ph.style.transform=`translateX(${t*px}px)`;if(lastPlaying!==playing){$('play').textContent=playing?'❚❚':'▶';$('play').setAttribute('aria-label',playing?'Pause':'Play');$('play').setAttribute('aria-pressed',String(playing));lastPlaying=playing;}
 const m=engine.meter;const val=m?.peak??0; if(++samples%3===0){if(dock==='mixer'&&showingDock){const levels=engine.trackMeters;for(const m of $('dock').querySelectorAll('[data-track-meter]')){const level=levels[m.dataset.trackMeter];m.value=Math.min(1,level?.peak??0);m.title=`RMS ${(20*Math.log10(level?.rms||1e-10)).toFixed(1)} dBFS`;}}$('masterMeter').value=Math.min(1,val);$('masterReadout').textContent=val>0?`${(20*Math.log10(val)).toFixed(1)} dBFS${val>=1?' CLIP':''}`:'−∞ dBFS';}if(playing)peakSeen=Math.max(peakSeen,val);
 if(video?.isConnected)videoSync.sync(p,t,playing);
}
Object.defineProperty(window,'scoreDiagnostics',{value:()=>({time:engine.time,playing:engine.playing,meter:engine.meter,peakSeen,revision,tracks:p?.tracks.length,ready,mountedTimelineRows:$('timeline')?.querySelectorAll('.track-row').length,mountedTimelineClips:$('timeline')?.querySelectorAll('[data-clip-key]').length,timelineRowHeight:65})});
$('play').onclick=togglePlay;$('stop').onclick=()=>engine.stop();$('loop').onclick=()=>edit('Toggle loop',q=>q.loop=q.loop?(loopRange=q.loop,null):(loopRange??{start:0,end:extent()}));$('undo').onclick=()=>undo.length&&save(undo.at(-1),'Undo','undo');$('redo').onclick=()=>redo.length&&save(redo.at(-1),'Redo','redo');
$('newTrack').onclick=()=>addTrack('audio');$('newMidi').onclick=()=>addTrack('midi');$('marker').onclick=()=>{const name=prompt('Cue name','New Cue');if(name?.trim())edit('Add cue',q=>q.markers.push({id:uid(),time:engine.time,name:name.trim()}));};$('rulerMode').onchange=renderTimeline;$('crossfade').onclick=crossfade;$('split').onclick=split;$('duplicate').onclick=dupe;$('remove').onclick=remove;
$('files').onchange=e=>{const files=[...e.target.files];e.target.value='';importFiles(files).catch(inform);};$('search').oninput=renderAssets;for(const id of ['Library','Inspector']){const panel=$(id.toLowerCase());panel.hidden=localStorage.getItem(id)==='hidden';$('show'+id).onclick=()=>{panel.hidden=!panel.hidden;localStorage.setItem(id,panel.hidden?'hidden':'shown');};}
for(const b of document.querySelectorAll('[data-dock]'))b.onclick=()=>{dock=b.dataset.dock;if(!showingDock)$('collapseDock').click();if(dock==='music'){const height=Math.min(Math.max(300,$('dock').clientHeight),innerHeight*.55);$('dock').style.height=`${height}px`;localStorage.setItem('dockHeight',String(Math.round(height)));}renderDock();};
const arrangement=$('arrangement');let timelineFrame=0;arrangement.addEventListener('scroll',()=>{if(timelineFrame)return;timelineFrame=requestAnimationFrame(()=>{timelineFrame=0;renderTimeline();});},{passive:true});new ResizeObserver(()=>{if(p)renderTimeline();}).observe(arrangement);arrangement.addEventListener('dragover',e=>e.preventDefault());arrangement.addEventListener('drop',e=>{if(e.defaultPrevented)return;e.preventDefault();importFiles([...e.dataTransfer.files]).catch(inform);});
function zoom(v,anchor){if(!p)return;const old=px;px=clamp(v,8,200);$('zoom').value=px;const head=$('timeline').querySelector('.trackhead')?.clientWidth??164;const coordinate=(arrangement.scrollLeft+anchor-head)/old;renderTimeline();arrangement.scrollLeft=Math.max(0,coordinate*px-anchor+head);}
$('zoom').oninput=e=>zoom(+e.target.value,arrangement.clientWidth/2);arrangement.addEventListener('wheel',e=>{if(e.metaKey||e.ctrlKey){e.preventDefault();zoom(px*Math.exp(-e.deltaY*.012),e.clientX-arrangement.getBoundingClientRect().left);}},{passive:false});
const delivery=mountDelivery({button:$('export'),el,api,project:()=>({...p,revision}),engine,token:()=>token,save,download,inform,afterRestore:refreshRestoredMedia,status:text=>setStatus(text??`Saved · r${revision}`)});
$('files').parentElement.after(delivery.importButton);
const shelf=mountProjectShelf({el,api,project:()=>({revision,project:p}),token:()=>token,inform});
$('quickStart').before(btn('Projects',shelf.open));
const emptySession=()=>Boolean(p&&!p.tracks.length&&!p.video&&!p.markers.length);
function createStarter(){if(!emptySession())return inform('The synthetic starter requires an empty arrangement.');engine.stop();return save(scoringStarter(),'Load synthetic starter cue');}
const help=installStudioHelp({el,btn,actions:{importMedia:()=>$('files').click(),openActivity:()=>document.querySelector('[data-dock=activity]').click(),openBundle:()=>delivery.importButton.querySelector('input').click(),createStarter,createBlank:()=>{if(emptySession())$('project').click();}}});
$('quickStart').onclick=()=>help({empty:emptySession()});
$('project').onclick=()=>p&&sessionEditor({el,btn,field,edit,p});
$('collapseDock').onclick=()=>{showingDock=!showingDock;$('dock').hidden=!showingDock;$('dockResize').hidden=!showingDock;$('collapseDock').textContent=showingDock?'Hide dock':'Show dock';};
const grip=$('dockResize'), dockNode=$('dock');
dockNode.style.height=`${clamp(parseInt(localStorage.getItem('dockHeight'),10)||127,90,500)}px`;
grip.onpointerdown=e=>{const y=e.clientY,h=dockNode.clientHeight;grip.setPointerCapture(e.pointerId);grip.onpointermove=ev=>{dockNode.style.height=`${clamp(h+y-ev.clientY,90,Math.max(100,Math.min(500,innerHeight*.55)))}px`;};const end=()=>{grip.onpointermove=null;localStorage.setItem('dockHeight',String(dockNode.clientHeight));};grip.onpointerup=grip.onpointercancel=end;};

document.addEventListener('keydown',e=>{if(!p||document.querySelector('dialog[open]')||/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)||document.activeElement?.isContentEditable)return;const mod=e.metaKey||e.ctrlKey;const k=e.key.toLowerCase();if(k===' '&&e.target.tagName!=='BUTTON'){e.preventDefault();togglePlay();}else if(mod&&k==='z'){e.preventDefault();$(e.shiftKey?'redo':'undo').click();}else if(mod&&k==='d'){e.preventDefault();dupe();}else if(mod&&(k==='c'||k==='x')&&chosenClips().length){e.preventDefault();copied=structuredClone(chosenClips().map(({t,c})=>({tid:t.id,c}))); if(k==='x')remove();}else if(mod&&k==='v'&&copied&&track()?.kind!=='midi'&&track()){e.preventDefault();const at=snap(engine.time),[a]=span(copied),one=copied.every(x=>x.tid===copied[0].tid);edit('Paste clips',(q,t)=>copied.forEach(({tid,c})=>(one?t:q.tracks.find(row=>row.id===tid&&row.kind!=='midi')??t).clips.push({...c,id:uid(),start:at+(c.start-a)}))); }else if(k==='backspace'||k==='delete'){e.preventDefault();remove();}else if(k==='s'&&!mod)split();});
try{const [session,data]=await Promise.all([api('session'),api('project')]);token=session.token;p=data.project;await engine.load(p);ready=true;accept(data);chatWorkspace=mountChatWorkspace($('chatRoot'),{api:makeChatApi(),onOpenStudio:showStudio,onExport:async({taskId,format,mode,filename})=>{try{const blob=await makeChatApi().exportFilmTask(taskId,format,mode),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=filename||`cinescore.${format}`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}catch(error){inform(error);}},onApplyScore:async({taskId,taskKind,revision:baseRevision})=>{try{const result=await makeChatApi().applyTask(taskId,taskKind,baseRevision);if(result.project)accept(result.project);else{const current=await api('project');accept(current);}await showStudio({projectId:activeProjectId,revision});}catch(error){inform(error);}},onConversationChange:id=>{const url=new URL(location.href);url.searchParams.set('conversation',id);history.replaceState(null,'',url);}});$('showChat').onclick=showChat;showChat();const selected=new URL(location.href).searchParams.get('conversation');if(selected)await chatWorkspace.openConversation(selected).catch(inform);await refreshAssets();instrumentBanks=await fetch('/instruments.json').then(r=>r.ok?r.json():{}).catch(()=>({}));renderDetails();renderTimeline();const stream=new EventSource('/api/events');stream.addEventListener('project',e=>{const data=JSON.parse(e.data);if(!busy&&data.revision>revision){undo=[];redo=[];}accept(data);refreshAssets().catch(inform);});animate();}catch(e){inform(e);setStatus('Initialization failed');}
