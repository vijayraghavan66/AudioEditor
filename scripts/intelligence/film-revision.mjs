import { createHash } from 'node:crypto';

const round=value=>Math.round(value*1000)/1000;

/** Apply a small, explicit edit to an existing score plan while preserving all unrelated notes. */
export function reviseFilmComposition(plan, text, { cues = [], seed = 1 } = {}) {
  if(!plan?.brief||!Array.isArray(plan.tracks)||typeof text!=='string'||!text.trim()||text.length>2000)throw new TypeError('A score plan and bounded revision request are required');
  const updated=structuredClone(plan),request=text.trim(),duration=updated.brief.duration,bpm=updated.brief.bpm;
  const time=explicitTime(request),targetCue=time===null?matchCue(request,cues):null;
  if(time===null&&/villain|hero|entrance|entry|fight|chase|reveal|ending|end|climax|dialogue|romantic/i.test(request)&&cues.length&&!targetCue)throw new TypeError('I could not match that story moment to a grounded cue. Correct its cue label in Chat or include a timestamp, such as “at 32 seconds”.');
  const start=clamp(time??targetCue?.timeSeconds??null,0,duration),nextCue=targetCue&&cues.find(cue=>cue.timeSeconds>targetCue.timeSeconds);
  const windowStart=start===null?0:Math.max(0,start-0.12),windowEnd=start===null?duration:Math.min(duration,nextCue?.timeSeconds??start+Math.max(2,60/bpm*8));
  const changes=[],lower=request.toLowerCase();
  const asksPower=/powerful|stronger|bigger|heavier|mass|elevat/.test(lower);
  const asksDrums=/drum|percussion|thavil|parai|tavil|para[iy]/.test(lower)||(asksPower&&!/bass|sub/.test(lower));
  const asksBass=/bass|sub|low end|low-end/.test(lower)||(asksPower&&!/drum|percussion/.test(lower));
  const preserveMelody=/keep (?:the )?melody|preserve (?:the )?melody|melody (?:should )?stay/.test(lower);
  const asksEmotional=/emotional|heartfelt|moving|tender/.test(lower);
  if(!asksDrums&&!asksBass&&!asksEmotional)throw new TypeError('I could not identify a targeted musical edit. Try naming bass, drums, or emotional lift and a time/cue.');

  if(asksBass){
    let bass=updated.tracks.find(track=>/bass|pulse|low/i.test(`${track.role} ${track.name}`));
    if(!bass){bass={id:`revision-bass-${hash(request)}`,name:'Bass pulse',kind:'midi',instrument:'sawtooth',gain:.82,role:'bass',notes:[]};updated.tracks.push(bass);}
    const before=bass.notes.filter(note=>inside(note.start,windowStart,windowEnd)).length;
    for(const note of bass.notes)if(inside(note.start,windowStart,windowEnd)){note.pitch=Math.max(28,note.pitch-12);note.velocity=round(Math.min(1,note.velocity*1.2));}
    if(start!==null)bass.notes.push({id:`revision-sub-${hash(`${request}:${start}`)}`,pitch:28,start:round(start),duration:Math.min(.35,Math.max(.08,windowEnd-start)),velocity:.98,role:'bass-drop'});
    changes.push({trackId:bass.id,trackName:bass.name,operation:'strengthen bass in selected cue',timeRange:{start:windowStart,end:windowEnd},affectedNotes:before+(start!==null?1:0)});
  }
  if(asksDrums){
    let drums=updated.tracks.find(track=>/drum|percussion|thavil|parai/i.test(`${track.role} ${track.name}`));
    if(!drums){drums={id:`revision-drums-${hash(request)}`,name:/thavil|parai|tavil/i.test(lower)?'Thavil / parai rhythm · sample mapping needed':'Cinematic drums',kind:'midi',instrument:'square',gain:.72,role:'percussion',notes:[],requestedArticulation:/thavil|parai|tavil/i.test(lower)?['thavil','parai']:undefined};updated.tracks.push(drums);}
    const existing=drums.notes.filter(note=>inside(note.start,windowStart,windowEnd));
    if(existing.length){for(const note of existing)note.velocity=round(Math.min(1,note.velocity*1.18));}
    else{
      const beat=60/bpm,bar=beat*4,from=start??0,to=Math.min(windowEnd,from+bar*2),steps=Math.ceil((to-from)/(beat/2));
      for(let index=0;index<steps;index++){
        const at=from+index*beat/2;if(at>=to||at>=duration)break;
        const beatIndex=index%8,pitch=beatIndex===0||beatIndex===4?36:beatIndex===2||beatIndex===6?38:42;
        drums.notes.push({id:`revision-drum-${hash(`${request}:${round(at)}`)}`,pitch,start:round(at),duration:Math.min(.12,duration-at),velocity:pitch===42?.52:.94,role:'percussion'});
      }
    }
    changes.push({trackId:drums.id,trackName:drums.name,operation:existing.length?'increase drum accents in selected cue':'add a two-bar drum pattern at selected cue',timeRange:{start:windowStart,end:windowEnd},affectedNotes:existing.length||drums.notes.length});
  }
  if(asksEmotional){
    const bed=updated.tracks.find(track=>/bed|pad|harmony/i.test(`${track.role} ${track.name}`));
    if(bed){const affected=bed.notes.filter(note=>inside(note.start,windowStart,windowEnd));for(const note of affected)note.velocity=round(Math.min(.85,note.velocity*1.12));changes.push({trackId:bed.id,trackName:bed.name,operation:'lift harmonic bed gently in selected cue',timeRange:{start:windowStart,end:windowEnd},affectedNotes:affected.length});}
    if(!bed)changes.push({trackId:null,trackName:null,operation:'emotional lift suggested for manual review',timeRange:{start:windowStart,end:windowEnd},affectedNotes:0});
  }
  if(preserveMelody&&!changes.some(change=>change.trackName&&/melody|motif/i.test(change.trackName)))changes.forEach(change=>{change.preservesMelody=true;});
  const cueName=targetCue?.title??(start===null?'Whole cue':`Revision at ${round(start)}s`);
  updated.brief.title=`${plan.brief.title} · Revision`;
  updated.brief.cuePoints=[...updated.brief.cuePoints.filter(cue=>Math.abs(cue.time-(start??-1))>.1),...(start===null?[]:[{name:cueName,time:round(start)}])].slice(0,128);
  updated.cuePoints=updated.brief.cuePoints;
  updated.id=`${plan.id}-rev-${hash(`${request}:${seed}`)}`;
  updated.evaluation={iteration:(plan.evaluation?.iteration??0)+1,status:'targeted-revision',measurements:null,findings:[]};
  return {plan:updated,changeSet:{summary:request,matchedCue:targetCue?{id:targetCue.id,title:targetCue.title,timeSeconds:targetCue.timeSeconds}:null,timeRange:{start:windowStart,end:windowEnd},changes,preservedTrackIds:preserveMelody?updated.tracks.filter(track=>/melody|motif/i.test(`${track.role} ${track.name}`)).map(track=>track.id):[],method:'bounded-structured-edit'}};
}

/** Build non-destructive Studio operations for an already-applied score revision. */
export function filmPlanDiffOperations(before, after) {
  if(!before?.schemaVersion||!after?.schemaVersion||!Array.isArray(before.tracks)||!Array.isArray(after.tracks))throw new TypeError('Both composition plans are required');
  const operations=[],oldTracks=new Map(before.tracks.map(track=>[track.id,track]));
  for(const track of after.tracks){
    const previous=oldTracks.get(track.id);
    if(!previous){operations.push({op:'add_track',id:track.id,name:track.name,kind:'midi',instrument:track.instrument},{op:'mix_track',track:track.id,gain:track.gain});for(const note of track.notes??[])operations.push(noteOperation('add_note',track.id,note));continue;}
    const oldNotes=new Map((previous.notes??[]).map(note=>[note.id,note]));
    for(const note of track.notes??[]){const old=oldNotes.get(note.id);if(!old)operations.push(noteOperation('add_note',track.id,note));else if(['pitch','start','duration','velocity'].some(key=>old[key]!==note[key]))operations.push(noteOperation('edit_note',track.id,note));}
    if(previous.gain!==track.gain)operations.push({op:'mix_track',track:track.id,gain:track.gain});
    if(previous.instrument!==track.instrument||JSON.stringify(previous.sampleMap??[])!==JSON.stringify(track.sampleMap??[]))operations.push({op:'set_midi_instrument',track:track.id,instrument:track.instrument,...(track.sampleMap?{sampleMap:track.sampleMap}:{})});
  }
  const oldCues=new Set(before.cuePoints.map(cue=>`${cue.name}:${cue.time}`));
  for(const cue of after.cuePoints)if(!oldCues.has(`${cue.name}:${cue.time}`))operations.push({op:'add_cue',id:`cue-${hash(`${after.id}:${cue.name}:${cue.time}`)}`,name:cue.name,time:cue.time});
  if(operations.length<1||operations.length>512)throw new RangeError('The targeted revision has no supported operations or exceeds the 512 operation limit');
  return operations;
}

function inside(time,start,end){return time>=start&&time<=end;}
function explicitTime(text){let match=text.match(/(?:at|around|near)\s+(\d{1,2}):(\d{2})(?!\d)/i);if(match)return Number(match[1])*60+Number(match[2]);match=text.match(/(?:at|around|near)\s+(\d+(?:\.\d+)?)\s*(?:seconds?|secs?|s)\b/i);return match?Number(match[1]):null;}
function matchCue(text,cues){const normalized=text.toLowerCase();const keywords=['villain','hero','entrance','entry','fight','chase','reveal','ending','end','climax','dialogue','romantic'];const key=keywords.find(word=>normalized.includes(word));if(!key)return null;return cues.find(cue=>`${cue.title} ${cue.description??''}`.toLowerCase().includes(key))??null;}
function hash(value){return createHash('sha256').update(value).digest('hex').slice(0,12);}
function clamp(value,min,max){return value===null?null:Math.max(min,Math.min(max,value));}
function noteOperation(op,track,note){return {op,track,id:note.id,pitch:note.pitch,start:note.start,duration:note.duration,velocity:note.velocity};}
