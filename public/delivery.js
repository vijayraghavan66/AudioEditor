import { renderProject } from './render-project.js';
import { mediaRepair } from './media-repair.js';

export function mountDelivery({button,el,api,project,engine,token,save,download,inform,afterRestore,status}) {
  const dialog=el('dialog',{class:'studio-dialog','aria-label':'Delivery and recovery'});
  let controller;
  const note=el('p',{class:'dialog-status',role:'status'});
  const format=el('select',{'aria-label':'Export format'},...[
    ['wav','Stereo WAV · 48 kHz / 24-bit'],['mp3','MP3 listening preview'],['stems','Aligned audio stems'],['mp4','Scored movie · MP4'],['bundle','Portable project bundle']
  ].map(([value,text])=>el('option',{value,text})));
  const region=el('input',{type:'checkbox'});
  const master=el('input',{type:'checkbox'});
  const masterLabel=el('label',{},master,' Master to −16 LUFS / −1 dBTP (optional; WAV / MP3 only)');
  const mode=el('select',{'aria-label':'Movie audio'},...[
    ['music','Music only'],['source','Original movie audio'],['combined','Original audio + score']
  ].map(([value,text])=>el('option',{value,text})));
  const regionLabel=el('label',{},region,' Render loop region');
  const modeLabel=el('label',{},'Picture soundtrack',mode);
  const run=el('button',{text:'Render / Download',class:'primary'});
  const analyze=el('button',{text:'Analyze loudness'});
  const close=el('button',{text:'Close',onclick:()=>dialog.close()});
  const cancel=el('button',{text:'Cancel job',hidden:true,onclick:()=>controller?.abort()});
  const history=el('div',{class:'revision-list'});
  const tabs=el('div',{class:'dialog-actions'});
  const exportBody=el('section',{},el('label',{},'Format',format),regionLabel,modeLabel,masterLabel,el('div',{class:'dialog-actions'},run,analyze,cancel));
  const recoveryBody=el('section',{hidden:true},el('p',{text:'Restoring a snapshot creates a new revision. Source media and earlier revisions are preserved.'}),history);
  const refresh=async()=>{
    history.textContent='Loading versions…';
    try {
      const data=await api('history');
      const rows=Array.isArray(data)?data:data.history??data.revisions??[];
      history.replaceChildren(...rows.map(row=>el('div',{class:'revision-row'},el('span',{text:`r${row.revision} · ${row.label??'Snapshot'}`}),el('button',{text:'Restore',disabled:row.revision===project().revision,onclick:async e=>{
        const b=e.currentTarget;b.disabled=true;
        try {const initial=project().revision;const older=await api(`history/${row.revision}`);if(project().revision!==initial)throw Error('The project changed while loading the snapshot. Try restoring again.');if(!older.project)throw Error('Snapshot has no project');if(await save(older.project,`Restore revision ${row.revision}`)){note.textContent=`Restored revision ${row.revision}.`;await refresh();}}catch(error){inform(error);}finally{b.disabled=false;}
      }}))));
      if(!rows.length)history.textContent='No earlier revisions have been recorded.';
    }catch(e){history.textContent=e.message;}
  };
  const repair=mediaRepair({el,api,project,token,afterRestore});
  function tab(section){exportBody.hidden=section!=='export';recoveryBody.hidden=section!=='recovery';repair.body.hidden=section!=='media';if(section==='recovery')void refresh();if(section==='media')void repair.scan();}
  tabs.append(el('button',{text:'Export',onclick:()=>tab('export')}),el('button',{text:'Version history',onclick:()=>tab('recovery')}),el('button',{text:'Repair media',onclick:()=>tab('media')}),close);
  dialog.append(el('h2',{text:'Delivery & Recovery'}),tabs,exportBody,recoveryBody,repair.body,note);
  document.body.append(dialog);
  function options(){const q=project();regionLabel.hidden=!q.loop||['bundle','mp4'].includes(format.value);modeLabel.hidden=format.value!=='mp4';masterLabel.hidden=!['wav','mp3'].includes(format.value);if(masterLabel.hidden)master.checked=false;analyze.disabled=!!controller;run.disabled=!!controller||(format.value==='mp4'&&!q.video);}
  format.onchange=options;
  button.onclick=()=>{tab('export');options();note.textContent='';dialog.showModal();};
  analyze.onclick=async()=>{
    if(controller)return;
    const q=structuredClone(project()), range=region.checked&&!regionLabel.hidden?'loop':'full';
    controller=new AbortController();const {signal}=controller;
    options();cancel.hidden=false;note.textContent='Measuring the unmastered timeline…';
    try {
      const {blob}=await renderProject({project:q,engine,format:'wav',range,token:token(),signal});
      const metrics=await api('delivery?format=loudness',{method:'POST',headers:{Authorization:`Bearer ${token()}`,'Content-Type':'audio/wav'},body:blob,signal});
      const display=(value,unit)=>Number.isFinite(value)?`${value.toFixed(1)} ${unit}`:'not measurable';
      note.textContent=`Integrated: ${display(metrics.integratedLufs,'LUFS')} · Range: ${display(metrics.loudnessRangeLu,'LU')} · True peak: ${display(metrics.truePeakDbfs,'dBTP')}`;
    }catch(error){note.textContent=signal.aborted?'Analysis cancelled.':error.message;}
    finally{controller=null;cancel.hidden=true;options();}
  };
  run.onclick=async()=>{
    if(controller)return;
    const q=structuredClone(project()), type=format.value, soundtrack=mode.value, mastering=master.checked;
    const range=!regionLabel.hidden&&region.checked?'loop':'full';
    controller=new AbortController();const {signal}=controller;
    options();cancel.hidden=false;button.disabled=true;note.textContent='Rendering timeline…';status('Rendering…');
    try {
      const {blob,filename}=await renderProject({project:q,engine,format:type,range,soundtrack,master:mastering,token:token(),signal,onProgress:text=>{note.textContent=text;}});
      download(blob,filename);
      note.textContent='Download ready.';
    }catch(e){note.textContent=signal.aborted?'Job cancelled.':e.message;if(!signal.aborted)inform(e);}
    finally{controller=null;button.disabled=false;cancel.hidden=true;options();status();}
  };
  return {open:()=>button.click(), importButton:el('label',{class:'import-button'},'Open project bundle',el('input',{type:'file',accept:'.cinescore',onchange:async e=>{
    const file=e.target.files[0];e.target.value='';if(!file||!confirm('Open this bundle in the current studio? The previous arrangement remains in version history.'))return;
    const revisionAtOpen=project().revision;
    try{const {importBundle}=await import('./portable.js');const restored=await importBundle(file,token());if(project().revision!==revisionAtOpen)throw Error('The arrangement changed during import. Open the bundle again when editing has paused.');await save(restored,`Open bundle: ${restored.name}`.slice(0,256));}catch(error){inform(error);}
  }}))};
}
