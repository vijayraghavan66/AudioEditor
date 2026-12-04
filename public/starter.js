// Original synthetic example. No external samples, reference music or user files.
export function scoringStarter(){
 const track=(id,name,color,instrument,gain,pan,notes,fx=[])=>({id,name,color,instrument,kind:'midi',gain,pan,mute:false,solo:false,notes:notes.map(([pitch,start,duration,velocity],i)=>({id:`${id}-${i}`,pitch,start,duration,velocity})),clips:[],fx});
 return {name:'First Cue · Synthetic Starter',bpm:96,key:'D minor',fps:24,master:.7,duration:10,video:null,loop:null,markers:[{id:'entrance',name:'Entrance',time:0},{id:'reveal',name:'Reveal',time:5},{id:'out',name:'End cue',time:9.375}],tracks:[
  track('starter-low','Low pulse','#d9a76e','sine',.46,0,[[38,0,.38,.85],[38,1.25,.25,.68],[36,2.5,.55,.75],[34,3.75,.6,.68],[38,5,.92,.92],[38,6.25,.34,.67],[33,7.5,.5,.67],[38,8.75,.52,.8]]),
  track('starter-motif','Lead motif','#79bac6','triangle',.32,.12,[[62,1.25,.36,.74],[65,1.875,.36,.65],[69,2.5,.8,.72],[64,3.75,.65,.66],[62,5,.56,.86],[65,5.625,.44,.67],[69,6.25,.6,.75],[72,7.5,.45,.65],[69,8.125,.42,.62],[62,8.75,.54,.76]],[{type:'delay',time:.3125,feedback:.27,mix:.25}]),
  track('starter-bed','Dark pad','#b494ce','triangle',.18,-.15,[[50,0,2.4,.51],[57,0,2.4,.54],[48,2.5,2.3,.5],[55,2.5,2.3,.48],[50,5,2.4,.54],[53,5,2.4,.55],[57,5,2.4,.5],[50,7.5,1.85,.51],[57,7.5,1.85,.48]],[{type:'lowpass',frequency:680,Q:.7},{type:'reverb',seconds:1.2,mix:.24}])
 ]};
}
