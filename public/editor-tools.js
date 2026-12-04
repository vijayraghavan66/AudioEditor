const labels={highpass:'High-pass',lowpass:'Low-pass',eq:'Parametric EQ',compressor:'Compressor',limiter:'Peak limiter (hard ceiling)',saturation:'Saturation',reverb:'Reverb',delay:'Delay',width:'Stereo width'};
const defaults={highpass:{frequency:90,Q:.7},lowpass:{frequency:6000,Q:.7},eq:{low:0,mid:0,high:0,midFrequency:1000,Q:1},compressor:{threshold:-18,ratio:4,attack:.012,release:.22},limiter:{threshold:-1},saturation:{drive:2,mix:.4},reverb:{seconds:1.3,mix:.18},delay:{time:.25,feedback:.2,mix:.18},width:{width:1}};
const params={frequency:[20,20000],midFrequency:[20,20000],Q:[.05,30],low:[-24,24],mid:[-24,24],high:[-24,24],threshold:[-100,0],ratio:[1,20],attack:[0,1],release:[0,1],mix:[0,1],time:[.01,5],seconds:[.05,6],feedback:[0,.9],drive:[1,30],width:[0,2]};
export function effectsEditor({el,btn,field,chain,apply}){
  const picker=el('select',{'aria-label':'Add effect'},...Object.entries(labels).map(([value,text])=>el('option',{value,text})));
  const group=el('div',{class:'fx-tools'},el('div',{class:'row-buttons'},picker,btn('Insert',()=>apply([...chain,{type:picker.value,...defaults[picker.value]}]))));
  for(const [i,fx] of chain.entries()){
    const modify=(key,v)=>apply(chain.map((f,j)=>j===i?{...f,[key]:v}:f));
    const entry=el('details',{class:'fx-entry'},el('summary',{text:labels[fx.type]??fx.type}),el('div',{class:'row-buttons'},btn('Bypass',()=>modify('bypass',!fx.bypass),!!fx.bypass),btn('Remove',()=>apply(chain.filter((_,j)=>j!==i)))));
    for(const [key,v] of Object.entries({...defaults[fx.type],...fx}))if(params[key]&&typeof v==='number')entry.append(field(key,v,n=>modify(key,n),{min:params[key][0],max:params[key][1],step:['attack','release','time'].includes(key)?.001:.01}));
    group.append(entry);
  }
  return group;
}
export function sessionEditor({el,btn,field,edit,p}){
  const dialog=el('dialog',{class:'studio-dialog','aria-label':'Session settings'});
  const text=(label,value)=>el('label',{},label,el('input',{type:'text',required:true,maxlength:256,value}));
  const name=text('Project name',p.name),key=text('Musical key',p.key);
  const bpm=field('Tempo (BPM)',p.bpm,()=>{},{min:20,max:400});
  const fps=field('Picture frame rate',p.fps,()=>{},{min:1,max:120,step:'any'});
  const form=el('form',{},name,key,bpm,fps,el('div',{class:'dialog-actions'},el('button',{type:'submit',class:'primary',text:'Apply'}),btn('Cancel',e=>{e.preventDefault();dialog.close();})));
  form.onsubmit=async e=>{e.preventDefault();const val=n=>n.querySelector('input').value;const ok=await edit('Update session settings',q=>{q.name=val(name).trim()||q.name;q.key=val(key).trim()||q.key;q.bpm=Number(val(bpm));q.fps=Number(val(fps));});if(ok)dialog.close();};
  dialog.append(el('h2',{text:'Session settings'}),form);document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove(),{once:true});dialog.showModal();
}
