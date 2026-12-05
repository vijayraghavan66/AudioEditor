// Browser-side API helpers. The lead UI can import these and wire openSampleCatalogue.
const json = async (url, options) => {
  const response = await fetch(url, { ...options, headers: { ...(options?.headers ?? {}) } });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
  return body;
};

export function searchSampleCatalogue({ q = '', page = 1, limit = 30 } = {}) {
  const params = new URLSearchParams({ q: String(q), page: String(page), limit: String(limit) });
  return json(`/api/sample-catalogue?${params}`);
}

export function searchIntelligentSamples({ q = '', offset = 0, limit = 30 } = {}) {
  const params = new URLSearchParams({ q:String(q), offset:String(offset), limit:String(limit) });
  return json(`/api/intelligence/search?${params}`);
}

export function previewSample(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new TypeError('Invalid sample id');
  return `/api/sample-catalogue/${id}/preview`;
}

export async function importSample(id) {
  if (!/^[a-f0-9]{64}$/.test(id)) throw new TypeError('Invalid sample id');
  const session = await json('/api/session');
  return json(`/api/sample-catalogue/${id}/import`, {
    method: 'POST', headers: { Authorization: `Bearer ${session.token}` },
  });
}

export function mountSampleCatalogue({ el, inform, place }) {
  const query = el('input', { type: 'search', placeholder: 'Search name or pack', 'aria-label': 'Search local samples' });
  const mode = el('select', { 'aria-label':'Sample search mode' },
    el('option',{value:'catalogue',text:'Name and folder'}),
    el('option',{value:'intelligent',text:'Intelligent match'}));
  const rows = el('div', { class: 'project-shelf-list' });
  const status = el('p', { role: 'status' });
  const player = el('audio', { controls: true, preload: 'none', 'aria-label': 'Sample preview' });
  const button = (text, onclick) => el('button', { type:'button', text, onclick });
  let current=1, generation=0, timer;
  const previous=button('Previous',()=>load(current-1)), next=button('Next',()=>load(current+1));
  const indexButton=button('Index local library',async event=>{
    const target=event.currentTarget;target.disabled=true;status.textContent='Starting local sample indexing…';
    try{
      const session=await json('/api/session');
      const job=await json('/api/intelligence/index',{method:'POST',headers:{Authorization:`Bearer ${session.token}`,'Content-Type':'application/json'},body:JSON.stringify({})});
      let state=job;
      while(state.status==='running'){
        await new Promise(resolve=>setTimeout(resolve,500));
        state=await json(`/api/intelligence/jobs/${job.id}`);
        const progress=state.progress??{};
        status.textContent=`Indexing local library · ${progress.indexed??0} new, ${progress.skipped??0} unchanged`;
      }
      if(state.status!=='completed')throw new Error(state.error??`Indexing ${state.status}`);
      status.textContent=`Indexed ${state.result.indexed}; skipped ${state.result.skipped} unchanged. Audio stays on this computer.`;
      mode.value='intelligent';await load(1);
    }catch(error){status.textContent=error.message;inform(error);}
    finally{target.disabled=false;}
  });
  const dialog=el('dialog',{class:'studio-dialog project-shelf','aria-labelledby':'local-catalogue-title'},
    el('h2',{id:'local-catalogue-title',text:'Local sample library'}),el('div',{class:'row-buttons'},mode,indexButton),query,rows,status,player,
    el('div',{class:'dialog-actions'},previous,next,button('Close',()=>dialog.close())));
  document.body.append(dialog);
  dialog.addEventListener('close',()=>{++generation;clearTimeout(timer);player.pause();player.removeAttribute('src');player.load();});
  query.oninput=()=>{++generation;clearTimeout(timer);timer=setTimeout(()=>load(1),200);};
  mode.onchange=()=>{++generation;void load(1);};
  async function load(page) {
    const id=++generation;
    status.textContent='Searching local samples…'; previous.disabled=next.disabled=true;
    try {
      let items,total,limit,indexedTotal=null;
      if(mode.value==='intelligent'){
        const result=await searchIntelligentSamples({q:query.value,offset:(page-1)*30,limit:30});
        ({items,count:total}=result);indexedTotal=result.index?.indexedSamples??0;limit=30;
      }else ({items,total,limit}=await searchSampleCatalogue({q:query.value,page}));
      if(id!==generation)return;
      current=page;
      rows.replaceChildren(...items.map(item=>el('div',{class:'project-shelf-entry'},
        el('div',{},el('strong',{text:item.name}),el('small',{text:mode.value==='intelligent'?`${item.sourcePath} · match ${(item.score*100).toFixed(0)}%${item.inferredInstrument?.family?` · ${item.inferredInstrument.family}`:''}`:item.provenance})),
        el('div',{class:'row-buttons'},button(`Preview ${item.name}`,()=>{
          player.src=previewSample(item.id);player.play().catch(inform);
        }),button(`Place ${item.name}`,async e=>{
          const target=e.currentTarget;target.disabled=true;
          try {await place(await importSample(item.id));dialog.close();}catch(error){inform(error);status.textContent=error.message;}finally{target.disabled=false;}
        })) )));
      status.textContent=total?`${(page-1)*limit+1}–${(page-1)*limit+items.length}${mode.value==='catalogue'?` of ${total} recordings`:' intelligent matches'}${indexedTotal===null?'':` · ${indexedTotal} indexed`}`:mode.value==='intelligent'?'No indexed matches. Index the local library or try a different description.':'No matching recordings in samples/.';
      previous.disabled=page===1;next.disabled=items.length<limit||(mode.value==='catalogue'&&page*limit>=total);
    }catch(error){if(id===generation)status.textContent=error.message;}
  }
  return ()=>{if(!dialog.open)dialog.showModal();void load(1);};
}
