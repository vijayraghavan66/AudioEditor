export function routingEditor({el,btn,field,p,t,edit,mix,uid,time}){
 const makeSelect=(label,value,rows,change)=>el('label',{},label,el('select',{onchange:e=>change(e.target.value)},...rows.map(([v,text])=>el('option',{value:v,text,selected:v===value}))));
 const buses=p.buses??[];
 const group=el('section',{class:'mix-automation'},el('div',{class:'section-title',text:'ROUTING & AUTOMATION'}));
 group.append(makeSelect('Output',t.bus??'',[['','Master'],...buses.map(b=>[b.id,b.name])],id=>mix(t.id,'bus',id||null)),btn('Create group bus',()=>{
  const name=prompt('Group bus name','Music group')?.trim();if(!name)return;
  edit('Create group bus',(q,tr)=>{const id=uid();(q.buses??=[]).push({id,name,gain:1,pan:0,mute:false});tr.bus=id;});
 }));
 const bus=buses.find(b=>b.id===t.bus);
 if(bus){const set=(key,v)=>edit(`Set bus ${key}`,q=>q.buses.find(b=>b.id===bus.id)[key]=v);group.append(field('Bus gain',bus.gain,v=>set('gain',v),{min:0,max:4}),field('Bus pan',bus.pan,v=>set('pan',v),{min:-1,max:1}),btn('Bus mute',()=>set('mute',!bus.mute),bus.mute),btn('Remove bus',()=>edit('Remove group bus',q=>{q.buses=q.buses.filter(b=>b.id!==bus.id);q.tracks.forEach(tr=>{if(tr.bus===bus.id)tr.bus=null;});})));}
 group.append(makeSelect('Duck from',t.duck?.source??'',[['','Off'],...p.tracks.filter(tr=>tr.id!==t.id).map(tr=>[tr.id,tr.name])],id=>mix(t.id,'duck',id?{source:id,amount:t.duck?.amount??.6}:null)));
 if(t.duck)group.append(field('Duck amount',t.duck.amount,v=>mix(t.id,'duck',{...t.duck,amount:v}),{min:0,max:1}));
 for(const [key,min,max] of [['gain',0,4],['pan',-1,1]]){
  const points=t.automation?.[key]??[];
  const change=(label,fn)=>edit(label,(q,tr)=>{const data=(tr.automation??={});data[key]=fn(data[key]??[]);});
  const details=el('details',{},el('summary',{text:`${key==='gain'?'Gain':'Pan'} points · ${points.length}`}));
  details.append(btn('Add at playhead',()=>{const at=Math.round(time()*1000)/1000;change(`Add ${key} automation`,list=>[...list.filter(p=>p.time!==at),{time:at,value:t[key]}].sort((a,b)=>a.time-b.time));}));
  for(const point of points.slice(0,200))details.append(el('div',{class:'row-buttons'},field(`${point.time.toFixed(3)} s`,point.value,v=>change(`Edit ${key} automation`,list=>list.map(p=>p.time===point.time?{...p,value:v}:p)),{min,max}),btn('×',()=>change(`Remove ${key} point`,list=>list.filter(p=>p.time!==point.time)))));
  if(points.length>200)details.append(el('p',{text:'Only the first 200 points are shown; all points play.'}));
  group.append(details);
 }
 return group;
}
