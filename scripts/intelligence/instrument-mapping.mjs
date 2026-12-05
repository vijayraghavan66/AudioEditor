/**
 * Deterministic General MIDI and sample compatibility helpers.
 * These functions reason about metadata only; they never load audio or SFZ banks.
 */

const PROGRAMS = [
  'Acoustic Grand Piano','Bright Acoustic Piano','Electric Grand Piano','Honky-tonk Piano','Electric Piano 1','Electric Piano 2','Harpsichord','Clavinet',
  'Celesta','Glockenspiel','Music Box','Vibraphone','Marimba','Xylophone','Tubular Bells','Dulcimer',
  'Drawbar Organ','Percussive Organ','Rock Organ','Church Organ','Reed Organ','Accordion','Harmonica','Tango Accordion',
  'Acoustic Guitar (nylon)','Acoustic Guitar (steel)','Electric Guitar (jazz)','Electric Guitar (clean)','Electric Guitar (muted)','Overdriven Guitar','Distortion Guitar','Guitar Harmonics',
  'Acoustic Bass','Electric Bass (finger)','Electric Bass (pick)','Fretless Bass','Slap Bass 1','Slap Bass 2','Synth Bass 1','Synth Bass 2',
  'Violin','Viola','Cello','Contrabass','Tremolo Strings','Pizzicato Strings','Orchestral Harp','Timpani',
  'String Ensemble 1','String Ensemble 2','SynthStrings 1','SynthStrings 2','Choir Aahs','Voice Oohs','Synth Voice','Orchestra Hit',
  'Trumpet','Trombone','Tuba','Muted Trumpet','French Horn','Brass Section','SynthBrass 1','SynthBrass 2',
  'Soprano Sax','Alto Sax','Tenor Sax','Baritone Sax','Oboe','English Horn','Bassoon','Clarinet',
  'Piccolo','Flute','Recorder','Pan Flute','Blown Bottle','Shakuhachi','Whistle','Ocarina',
  'Lead 1 (square)','Lead 2 (sawtooth)','Lead 3 (calliope)','Lead 4 (chiff)','Lead 5 (charang)','Lead 6 (voice)','Lead 7 (fifths)','Lead 8 (bass + lead)',
  'Pad 1 (new age)','Pad 2 (warm)','Pad 3 (polysynth)','Pad 4 (choir)','Pad 5 (bowed)','Pad 6 (metallic)','Pad 7 (halo)','Pad 8 (sweep)',
  'FX 1 (rain)','FX 2 (soundtrack)','FX 3 (crystal)','FX 4 (atmosphere)','FX 5 (brightness)','FX 6 (goblins)','FX 7 (echoes)','FX 8 (sci-fi)',
  'Sitar','Banjo','Shamisen','Koto','Kalimba','Bag pipe','Fiddle','Shanai',
  'Tinkle Bell','Agogo','Steel Drums','Woodblock','Taiko Drum','Melodic Tom','Synth Drum','Reverse Cymbal',
  'Guitar Fret Noise','Breath Noise','Seashore','Bird Tweet','Telephone Ring','Helicopter','Applause','Gunshot',
];
const RANGES = {
  Piano:[21,108],'Chromatic percussion':[48,96],Organ:[36,96],Guitar:[40,88],Bass:[28,67],Strings:[36,96],Ensemble:[36,96],
  Brass:[34,82],Reed:[40,88],Pipe:[48,96],'Synth lead':[36,96],'Synth pad':[36,96],'Synth effects':[24,108],Ethnic:[36,96],
  Percussive:[24,84],'Sound effects':[24,108],
};
const ROLES = {
  Piano:['harmony','melody','texture'],'Chromatic percussion':['melody','texture','accent'],Organ:['harmony','texture'],
  Guitar:['harmony','melody','rhythm'],Bass:['bass','foundation'],Strings:['harmony','melody','sustain'],
  Ensemble:['harmony','sustain','texture'],Brass:['melody','accent','harmony'],Reed:['melody','lead'],Pipe:['melody','lead'],
  'Synth lead':['lead','melody'],'Synth pad':['harmony','texture','sustain'],'Synth effects':['texture','accent','transition'],
  Ethnic:['melody','rhythm','accent'],Percussive:['rhythm','accent','transition'],'Sound effects':['texture','transition','accent'],
};
const familyFor = p => p < 8 ? 'Piano' : p < 16 ? 'Chromatic percussion' : p < 24 ? 'Organ' : p < 32 ? 'Guitar'
  : p < 40 ? 'Bass' : p < 48 ? 'Strings' : p < 56 ? 'Ensemble' : p < 64 ? 'Brass' : p < 72 ? 'Reed'
  : p < 80 ? 'Pipe' : p < 88 ? 'Synth lead' : p < 96 ? 'Synth pad' : p < 104 ? 'Synth effects'
  : p < 112 ? 'Ethnic' : p < 120 ? 'Percussive' : 'Sound effects';
const norm = value => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
const clamp = (v, lo=0, hi=1) => Math.max(lo,Math.min(hi,Number.isFinite(v)?v:lo));
const range = value => Array.isArray(value) && value.length===2 && Number.isInteger(Number(value[0])) && Number.isInteger(Number(value[1]))
  && Number(value[0])>=0 && Number(value[1])<=127 && Number(value[0])<=Number(value[1]) ? [Number(value[0]),Number(value[1])] : null;
const words = value => new Set((Array.isArray(value)?value:[value]).filter(x=>x!==undefined&&x!==null&&x!=='').map(norm));

/** Describe a zero-based General MIDI program; invalid values return null. */
export function mapMidiProgram(value) {
  const program=Number(value);
  if(!Number.isInteger(program)||program<0||program>127)return null;
  const family=familyFor(program);
  return {program,oneBasedProgram:program+1,name:PROGRAMS[program],family,roles:[...ROLES[family]],
    pitchRange:[...RANGES[family]],articulations:program>=40&&program<=55?['sustain','tremolo','pizzicato']:program>=112&&program<=119?['one-shot','percussive']:['sustain','one-shot']};
}

/** Convert a MIDI note number to pitch spelling and scientific-pitch octave. */
export function mapMidiNote(value,{program}={}) {
  const pitch=Number(value);
  if(!Number.isInteger(pitch)||pitch<0||pitch>127)return null;
  const pitchClass=['C','C#','D','D#','E','F','F#','G','G#','A','A#','B'][pitch%12];
  return {pitch,pitchClass,octave:Math.floor(pitch/12)-1,...(program===undefined?{}:{instrument:mapMidiProgram(program)})};
}

function inferFamily(text) {
  const rules=[
    ['Bass',/\b(sub bass|bass|808)\b/],['Strings',/\b(violin|viola|cello|strings?|orchestra|bowed)\b/],
    ['Brass',/\b(brass|trumpet|trombone|horn|tuba)\b/],['Percussive',/\b(kick|snare|hat|drum|percussion|taiko|thavil|parai|timpani)\b/],
    ['Guitar',/\b(guitar|sitar|banjo|shamisen|koto)\b/],['Piano',/\b(piano|keys|keyboard)\b/],
    ['Chromatic percussion',/\b(marimba|vibraphone|xylophone|bell|glockenspiel)\b/],['Synth pad',/\b(pad|drone|ambience|atmosphere)\b/],
    ['Synth lead',/\b(lead|synth|arp)\b/],['Sound effects',/\b(impact|whoosh|riser|sfx|noise|foley)\b/],
  ];
  return rules.find(([,re])=>re.test(text))?.[0]??'unknown';
}
function inferRoles(text) {
  const rows=[['bass',/\b(bass|sub|808|low end)\b/],['rhythm',/\b(drum|kick|snare|hat|percussion|rhythm|loop)\b/],
    ['lead',/\b(lead|melody|solo|topline)\b/],['harmony',/\b(chord|harmony|keys|piano|strings|brass)\b/],
    ['texture',/\b(pad|texture|ambience|atmosphere|drone|noise)\b/],['accent',/\b(hit|stab|accent|one shot|oneshot)\b/],
    ['transition',/\b(riser|whoosh|impact|transition|sweep)\b/]];
  return rows.filter(([,re])=>re.test(text)).map(([role])=>role);
}
const aliases=new Map([['low end','bass'],['sub','bass'],['sub bass','bass'],['kick','rhythm'],['drum','rhythm'],
  ['percussion','rhythm'],['topline','lead'],['solo','lead'],['pad','texture'],['ambience','texture'],['atmosphere','texture'],
  ['chord','harmony'],['chords','harmony'],['drone','sustain'],['hit','accent'],['stab','accent'],['riser','transition'],['impact','transition'],['sfx','texture']]);

/** Normalize catalog or user labels into a stable metadata shape. */
export function inferInstrumentMetadata(input={}) {
  const src=typeof input==='string'?{name:input}:input;
  const text=norm([src.name,src.instrument,src.family,src.role,...(src.tags??[])].filter(Boolean).join(' '));
  const gm=src.program===undefined?null:mapMidiProgram(src.program);
  const family=src.family??gm?.family??inferFamily(text);
  const roleItems=[...(src.roles??[]),...(src.role?[src.role]:[]),...(gm?.roles??[]),...inferRoles(text)]
    .map(item=>aliases.get(norm(item))??norm(item)).filter(Boolean);
  const limited=/\b(low|bass|sub|baritone|tenor)\b/.test(text);
  const upper=/\b(high|upper|bright|soprano|piccolo)\b/.test(text);
  const inferred=limited&&!upper?[28,60]:upper&&!limited?[72,108]:RANGES[family]??null;
  return {name:src.name?String(src.name):undefined,...(gm?{program:gm.program,programName:gm.name}:{}),
    family:family||'unknown',roles:[...new Set(roleItems)],pitchRange:range(src.pitchRange??src.range)??gm?.pitchRange??inferred,
    articulations:[...new Set([...(src.articulations??[]),...(src.articulation?[src.articulation]:[]),...(gm?.articulations??[])].map(norm).filter(Boolean))],
    tags:[...new Set((src.tags??[]).map(norm).filter(Boolean))]};
}

function overlap(a,b) {
  if(!a.size||!b.size)return null;
  let same=0;for(const item of a)if(b.has(item))same++;
  return same/new Set([...a,...b]).size;
}
function rangeScore(a,b) {
  if(!a||!b)return null;
  const inter=Math.max(0,Math.min(a[1],b[1])-Math.max(a[0],b[0])+1);
  return inter/(Math.max(a[1],b[1])-Math.min(a[0],b[0])+1);
}
function keyScore(a,b) {
  if(!a||!b)return null;
  const eq=new Map([['db','c#'],['eb','d#'],['gb','f#'],['ab','g#'],['bb','a#']]);
  const normalizeKey=value=>String(value).toLowerCase().replace(/♯/g,'#').replace(/♭/g,'b').replace(/\s+/g,'');
  const left=normalizeKey(a),right=normalizeKey(b);
  return (eq.get(left)??left)===(eq.get(right)??right)?1:0;
}
const WEIGHTS={instrument:.2,role:.2,register:.15,articulation:.1,key:.1,scale:.1,genre:.1,scene:.05};

/**
 * Score candidate fit for an instrument/production target. Missing dimensions
 * are omitted from normalization so sparse catalog records remain usable.
 */
export function scoreInstrumentCompatibility({target={},candidate={},profile={}}={}) {
  const tm=inferInstrumentMetadata(target),cm=inferInstrumentMetadata(candidate);
  const weights={...WEIGHTS,...(profile.compatibilityWeights??{})},components={},reasons=[];
  const add=(name,score,reason)=>{if(score===null)return;components[name]={score:clamp(score),weight:clamp(Number(weights[name]),0),reason};reasons.push(reason);};
  const tProgram=target.program===undefined?null:mapMidiProgram(target.program);
  const cProgram=candidate.program===undefined?null:mapMidiProgram(candidate.program);
  const tf=norm(target.family??tm.family),cf=norm(candidate.family??cm.family);
  if(tProgram&&cProgram){
    const same=tProgram.program===cProgram.program, family=tProgram.family===cProgram.family;
    add('instrument',same?1:family?.7:0,same?'Exact GM match: '+tProgram.name:family?'Same GM family: '+tProgram.family:'Different GM families');
  }else if(tf!=='unknown'&&cf!=='unknown')add('instrument',tf===cf?1:0,tf===cf?'Same instrument family: '+tm.family:'Different instrument families: '+tm.family+' vs '+cm.family);
  let r=overlap(words(target.roles??target.role),words(candidate.roles??candidate.role??cm.roles));
  if(r===null)r=overlap(words(tm.roles),words(cm.roles));
  add('role',r,r>0?'Production role overlaps':'Production roles do not overlap');
  const tRange=range(target.pitchRange)??(Number.isInteger(target.pitch)?[target.pitch,target.pitch]:null);
  const cRange=range(candidate.pitchRange)??(Number.isInteger(candidate.pitch)?[candidate.pitch,candidate.pitch]:cm.pitchRange);
  r=rangeScore(tRange,cRange);add('register',r,r>0?'Pitch ranges overlap':'Pitch ranges do not overlap');
  r=overlap(words(target.articulations??target.articulation),words(candidate.articulations??candidate.articulation??cm.articulations));
  add('articulation',r,r>0?'Articulation matches':'Articulation differs');
  r=keyScore(target.key,candidate.key);add('key',r,r>0?'Sample key matches cue key':'Sample key differs from cue key');
  r=overlap(words(target.scale??target.mode),words(candidate.scale??candidate.mode));add('scale',r,r>0?'Scale or mode matches':'Scale or mode differs');
  r=overlap(words(target.genre??target.genres),words(candidate.genre??candidate.genres??cm.tags));add('genre',r,r>0?'Genre metadata overlaps':'Genre metadata does not overlap');
  r=overlap(words(target.scene??target.mood??target.sceneTags),words(candidate.scene??candidate.mood??candidate.sceneTags??cm.tags));
  add('scene',r,r>0?'Scene or mood metadata overlaps':'Scene or mood metadata does not overlap');
  const total=Object.values(components).reduce((n,c)=>n+c.weight,0);
  const all=Object.values(weights).reduce((n,v)=>n+clamp(Number(v),0),0);
  const score=total?Object.values(components).reduce((n,c)=>n+c.score*c.weight,0)/total:.35;
  return {score:Math.round(clamp(score)*10000)/10000,components,reasons:reasons.length?reasons:['Insufficient metadata; candidate retained with neutral fallback score'],
    confidence:Math.round(clamp(all?total/all:0)*10000)/10000};
}

/** Return stable, explainable sample rankings, with candidates as the final tie-breaker. */
export function rankCompatibleSamples({target,candidates=[],profile={},limit=20}={}) {
  const max=Math.max(0,Math.min(500,Number.isFinite(Number(limit))?Math.floor(Number(limit)):20));
  return candidates.map(candidate=>({candidate,...scoreInstrumentCompatibility({target,candidate,profile})}))
    .sort((a,b)=>b.score-a.score||String(a.candidate.id??a.candidate.name??'').localeCompare(String(b.candidate.id??b.candidate.name??'')))
    .slice(0,max);
}

/**
 * Parse region metadata from a restricted SFZ text subset. Paths are returned
 * as text only: the caller must separately apply its pack-root safety checks.
 */
export function parseSfzInstrumentMetadata(text,{maxBytes=1_048_576,maxRegions=128}={}) {
  if(typeof text!=='string')throw new TypeError('SFZ source must be text');
  if(Buffer.byteLength(text,'utf8')>maxBytes)throw new RangeError('SFZ text exceeds '+maxBytes+' bytes');
  let global={},group={},section='';
  const regions=[];
  for(const raw of text.split(/\r?\n/)){
    const line=raw.replace(/(^|\s)\/\/.*$/,'').trim();
    const tokens=line.match(/(?:[^\s\"']+|\"(?:\\.|[^\"\\])*\"|'(?:\\.|[^'\\])*')+/g)??[];
    for(const token of tokens){
      const header=/^<([a-z]+)>$/i.exec(token);
      if(header){section=header[1].toLowerCase();if(section==='global'){global={};group={};}
        else if(section==='group')group={...global};
        else if(section==='region'){if(regions.length>=maxRegions)throw new RangeError('SFZ exceeds '+maxRegions+' regions');regions.push({...global,...group});}
        continue;}
      const pair=/^([a-z][\w]*)=(.*)$/i.exec(token);if(!pair)continue;
      const value=pair[2].replace(/^(\"|')|(\"|')$/g,'');
      if(section==='global')global[pair[1].toLowerCase()]=value;
      else if(section==='group')group[pair[1].toLowerCase()]=value;
      else if(section==='region'&&regions.length)regions.at(-1)[pair[1].toLowerCase()]=value;
    }
  }
  return regions.map((region,index)=>{
    const num=(key,fallback)=>{const value=region[key]===undefined?fallback:Number(region[key]);return Number.isInteger(value)&&value>=0&&value<=127?value:null;};
    const key=num('key',null),low=num('lokey',key??0),high=num('hikey',key??127);
    const root=num('pitch_keycenter',key??(low!==null&&high!==null?Math.round((low+high)/2):60));
    return {index,sample:typeof region.sample==='string'?region.sample:null,root,pitchRange:low!==null&&high!==null&&low<=high?[low,high]:null,
      velocityRange:[num('lovel',0),num('hivel',127)],sequence:num('seq_position',null),metadataOnly:true};
  });
}

export const GENERAL_MIDI_PROGRAMS=Object.freeze(PROGRAMS.map((name,program)=>Object.freeze({...mapMidiProgram(program),name})));
