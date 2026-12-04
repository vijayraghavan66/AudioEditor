import { projectAssetIds } from './portable.js';

export function mediaRepair({el, api, project, token, afterRestore}) {
  const list=el('div',{class:'revision-list'});
  const status=el('p',{role:'status'});
  const scanButton=el('button',{text:'Check project media'});
  const body=el('section',{hidden:true},el('p',{text:'Check that your arrangement’s files are present and the expected size. Restore any missing or damaged asset by choosing the original file; its content must match exactly.'}),scanButton,status,list);
  let version=0;
  const scan=async()=>{
    const run=++version, q=project(), ids=projectAssetIds(q);
    list.replaceChildren();scanButton.disabled=true;status.textContent='Checking project media…';
    try {
      const assets=new Map((await api('assets')).map(a=>[a.id,a]));
      const faults=[];let cursor=0;
      await Promise.all(Array.from({length:Math.min(6,ids.length)},async()=>{
        while(cursor<ids.length){
          const id=ids[cursor++], asset=assets.get(id);
          const response=await fetch(`/api/assets/${id}`,{method:'HEAD'});
          if(!response.ok)faults.push({id,asset,code:response.status});
        }
      }));
      if(run!==version)return;
      if(q.revision!==project().revision){status.textContent='The arrangement changed. Check project media again.';return;}
      status.textContent=!ids.length?'This arrangement has no media references.':faults.length?`${faults.length} of ${ids.length} files need attention.`:`All ${ids.length} referenced files are present and the expected size.`;
      for(const {id,asset,code} of faults){
        const name=asset?.name??id;
        const detail=el('p',{role:'status'});
        const input=el('input',{type:'file','aria-label':`Restore ${name}`,onchange:async e=>{
          const file=e.target.files[0];e.target.value='';if(!file)return;
          input.disabled=true;scanButton.disabled=true;detail.textContent='Verifying original file…';
          try{
            await api('assets/restore',{method:'POST',headers:{Authorization:`Bearer ${token()}`,'X-Restore-Asset':id},body:file});
            await afterRestore(id);
            await scan();
          }catch(error){detail.textContent=error.message;}
          finally{input.disabled=false;scanButton.disabled=false;}
        }});
        const problem=code===404?'Missing':code===422?'Damaged':`Unavailable (HTTP ${code})`;
        list.append(el('div',{},el('strong',{text:`${name} · ${problem}`}),asset&&[404,422].includes(code)?el('label',{},input):'',detail));
      }
    }catch(error){if(run===version)status.textContent=error.message;}
    finally{if(run===version)scanButton.disabled=false;}
  };
  scanButton.onclick=scan;
  return {body,scan};
}
