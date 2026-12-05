export function encodeWav(audio){const channels=audio.numberOfChannels,n=audio.length,rate=audio.sampleRate;const b=new ArrayBuffer(44+n*channels*3),d=new DataView(b),bytes=new Uint8Array(b);const name=(at,s)=>[...s].forEach((c,i)=>bytes[at+i]=c.charCodeAt());name(0,'RIFF');d.setUint32(4,b.byteLength-8,true);name(8,'WAVE');name(12,'fmt ');d.setUint32(16,16,true);d.setUint16(20,1,true);d.setUint16(22,channels,true);d.setUint32(24,rate,true);d.setUint32(28,rate*channels*3,true);d.setUint16(32,channels*3,true);d.setUint16(34,24,true);name(36,'data');d.setUint32(40,b.byteLength-44,true);const pcm=Array.from({length:channels},(_,i)=>audio.getChannelData(i));let pos=44;for(let i=0;i<n;i++)for(let c=0;c<channels;c++){const v=Math.min(8388607,Math.max(-8388608,Math.round(pcm[c][i]*8388608)));bytes[pos++]=v;bytes[pos++]=v>>8;bytes[pos++]=v>>16;}return b;}
export function parseMidi(buffer){const d=new DataView(buffer),s=new Uint8Array(buffer);let i=0;const u=()=>{if(i>=d.byteLength)throw Error('Truncated MIDI');return s[i++];};const type=v=>String.fromCharCode(...s.subarray(v,v+4));const vlq=()=>{let a=0;for(let j=0;j<4;j++){const v=u();a=(a<<7)|(v&127);if(!(v&128))return a;}throw Error('Invalid MIDI variable-length value');};if(d.byteLength<14||type(0)!=='MThd')throw Error('Not a MIDI file');const header=d.getUint32(4),format=d.getUint16(8),tracks=d.getUint16(10),div=d.getUint16(12);if(header<6||format>1||!div||(div&32768))throw Error('Only MIDI format 0/1 with ticks per quarter is supported');i=8+header;const tempos=[{tick:0,us:500000}], result=[];
 for(let tr=0;tr<tracks;tr++){if(i+8>d.byteLength||type(i)!=='MTrk')throw Error('Missing MIDI track');const end=i+8+d.getUint32(i+4);i+=8;if(end>d.byteLength)throw Error('Truncated MIDI track');let tick=0,status=0;const active=new Map();while(i<end){tick+=vlq();let ev=u();if(ev<128){i--;ev=status;if(!ev)throw Error('Malformed MIDI running status');}if(ev===255){const meta=u(),len=vlq();if(i+len>end)throw Error('Truncated MIDI event');if(meta===81&&len===3)tempos.push({tick,us:(s[i]<<16)|(s[i+1]<<8)|s[i+2]});i+=len;status=0;continue;}if(ev===240||ev===247){const len=vlq();i+=len;status=0;continue;}if(ev>=240)throw Error('Unsupported MIDI event');status=ev;const kind=ev>>4,pitch=u(),velocity=kind===12||kind===13?0:u();const key=((ev&15)<<7)|pitch;if(kind===9&&velocity){if(!active.has(key))active.set(key,[]);active.get(key).push({tick,pitch,velocity:velocity/127});}else if(kind===8||kind===9){const start=active.get(key)?.shift();if(start&&tick>start.tick)result.push({...start,end:tick});}}i=end;}
 tempos.sort((a,b)=>a.tick-b.tick);let seconds=0;for(let j=0;j<tempos.length;j++){const x=tempos[j],prev=tempos[j-1];if(prev)seconds+=(x.tick-prev.tick)*prev.us/(1e6*div);x.seconds=seconds;}const at=tick=>{let lo=0,hi=tempos.length;while(lo+1<hi){const m=(lo+hi)>>1;if(tempos[m].tick<=tick)lo=m;else hi=m;}const t=tempos[lo];return t.seconds+(tick-t.tick)*t.us/(div*1e6);};return result.sort((a,b)=>a.tick-b.tick).map(n=>({pitch:n.pitch,velocity:n.velocity,start:at(n.tick),duration:at(n.end)-at(n.tick)}));}
/** Parse generated MIDI into source-track/channel/program groups for instrument-aware import. */
export function parseMidiTracks(buffer) {
  const data = new DataView(buffer), bytes = new Uint8Array(buffer);
  let cursor = 0;
  const byte = end => { if (cursor >= end || cursor >= data.byteLength) throw Error('Truncated MIDI'); return bytes[cursor++]; };
  const textAt = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  const variable = end => {
    let value = 0;
    for (let count = 0; count < 4; count++) { const next = byte(end); value = (value << 7) | (next & 127); if (!(next & 128)) return value; }
    throw Error('Invalid MIDI variable-length value');
  };
  if (data.byteLength < 14 || textAt(0) !== 'MThd') throw Error('Not a MIDI file');
  const headerLength = data.getUint32(4), format = data.getUint16(8), trackCount = data.getUint16(10), division = data.getUint16(12);
  if (headerLength < 6 || format > 1 || !division || (division & 32768)) throw Error('Only MIDI format 0/1 with ticks per quarter is supported');
  cursor = 8 + headerLength;
  const tempos = [{ tick:0, microseconds:500000 }], parts = [];
  for (let trackIndex = 0; trackIndex < trackCount; trackIndex++) {
    if (cursor + 8 > data.byteLength || textAt(cursor) !== 'MTrk') throw Error('Missing MIDI track');
    const end = cursor + 8 + data.getUint32(cursor + 4); cursor += 8;
    if (end > data.byteLength) throw Error('Truncated MIDI track');
    let tick = 0, runningStatus = 0, trackName = '';
    const programs = new Map(), notes = new Map(), active = new Map();
    const getPart = (channel, program) => {
      const key = `${channel}:${program}`;
      if (!notes.has(key)) notes.set(key, { channel, program, notes:[] });
      return notes.get(key);
    };
    while (cursor < end) {
      tick += variable(end);
      let status = byte(end);
      if (status < 128) { cursor--; status = runningStatus; if (!status) throw Error('Malformed MIDI running status'); }
      if (status === 255) {
        const meta = byte(end), length = variable(end);
        if (cursor + length > end) throw Error('Truncated MIDI event');
        if (meta === 3) trackName = new TextDecoder().decode(bytes.subarray(cursor, cursor + length)).slice(0, 120);
        if (meta === 81 && length === 3) tempos.push({ tick, microseconds:(bytes[cursor] << 16) | (bytes[cursor + 1] << 8) | bytes[cursor + 2] });
        cursor += length; runningStatus = 0; continue;
      }
      if (status === 240 || status === 247) { const length = variable(end); cursor += length; if (cursor > end) throw Error('Truncated MIDI event'); runningStatus = 0; continue; }
      if (status >= 240) throw Error('Unsupported MIDI event');
      runningStatus = status;
      const kind = status >> 4, channel = status & 15;
      const first = byte(end), second = kind === 12 || kind === 13 ? 0 : byte(end);
      if (kind === 12) { programs.set(channel, first); continue; }
      const key = `${channel}:${first}`;
      if (kind === 9 && second > 0) {
        const program = programs.get(channel) ?? 0;
        const group = getPart(channel, program);
        if (!active.has(key)) active.set(key, []);
        active.get(key).push({ tick, pitch:first, velocity:second / 127, group });
      } else if (kind === 8 || (kind === 9 && second === 0)) {
        const started = active.get(key)?.shift();
        if (started && tick > started.tick) started.group.notes.push({ tick:started.tick, endTick:tick, pitch:started.pitch, velocity:started.velocity });
      }
    }
    cursor = end;
    for (const part of notes.values()) if (part.notes.length) parts.push({ trackIndex, trackName:trackName || `MIDI Track ${trackIndex + 1}`, ...part });
  }
  tempos.sort((a, b) => a.tick - b.tick);
  const timeline = [];
  let seconds = 0;
  for (const tempo of tempos) {
    const previous = timeline.at(-1);
    if (previous) seconds += (tempo.tick - previous.tick) * previous.microseconds / (1e6 * division);
    timeline.push({ ...tempo, seconds });
  }
  const toSeconds = tick => {
    let low = 0, high = timeline.length;
    while (low + 1 < high) { const middle = (low + high) >> 1; if (timeline[middle].tick <= tick) low = middle; else high = middle; }
    const tempo = timeline[low]; return tempo.seconds + (tick - tempo.tick) * tempo.microseconds / (division * 1e6);
  };
  const families = ['Piano','Chromatic percussion','Organ','Guitar','Bass','Strings','Ensemble','Brass','Reed','Pipe','Synth lead','Synth pad','Synth effects','Ethnic','Percussive','Sound effects'];
  return parts.map(part => ({
    ...part,
    family:part.channel === 9 ? 'Percussive' : families[Math.floor(part.program / 8)],
    notes:part.notes.map(note => ({ pitch:note.pitch, velocity:note.velocity, start:toSeconds(note.tick), duration:toSeconds(note.endTick) - toSeconds(note.tick) })),
  }));
}

export function writeMidi(notes,bpm=120){const hz=480*bpm/60,tempo=Math.round(6e7/bpm), body=[0,255,81,3,(tempo>>16)&255,(tempo>>8)&255,tempo&255], events=[];for(const n of notes){const start=Math.round(n.start*hz),end=Math.max(start+1,Math.round((n.start+n.duration)*hz));events.push([start,144,n.pitch,Math.max(1,Math.round(n.velocity*127))],[end,128,n.pitch,0]);}events.sort((a,b)=>a[0]-b[0]||a[1]-b[1]);let last=0;for(const [time,...ev]of events){let n=time-last;const delta=[n&127];while((n>>=7)>0)delta.unshift((n&127)|128);body.push(...delta,...ev);last=time;}body.push(0,255,47,0);const n=body.length,b=new Uint8Array(22+n);b.set([77,84,104,100,0,0,0,6,0,0,0,1,1,224,77,84,114,107,n>>>24,n>>>16,n>>>8,n]);b.set(body,22);return b;}
