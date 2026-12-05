import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';

const RATE=24_000, MAX_DURATION=600, MAX_NOTES=8192, MAX_OUTPUT_BYTES=64*1024*1024;

/** Render an editable symbolic plan to a bounded built-in-synth WAV preview. */
export async function renderPlanPreview(plan, outputPath, { signal, sampleRate=RATE } = {}) {
  if(!plan?.brief||!Array.isArray(plan.tracks)||typeof outputPath!=='string')throw new TypeError('A composition plan and output path are required');
  if(!Number.isInteger(sampleRate)||sampleRate<8000||sampleRate>48000)throw new RangeError('Preview sample rate must be 8000–48000 Hz');
  const duration=Number(plan.brief.duration);
  if(!Number.isFinite(duration)||duration<=0||duration>MAX_DURATION)throw new RangeError('Preview duration must be at most 10 minutes');
  const tracks=plan.tracks.slice(0,64),voices=[];
  const totalNotes=tracks.reduce((sum,track)=>sum+(Array.isArray(track.notes)?track.notes.length:0),0);
  if(totalNotes>MAX_NOTES)throw new RangeError(`Preview exceeds ${MAX_NOTES} notes`);
  for(const track of tracks)for(const note of (track.notes??[])){
    if(voices.length>=MAX_NOTES)throw new RangeError(`Preview exceeds ${MAX_NOTES} notes`);
    if(!Number.isInteger(note.pitch)||note.pitch<0||note.pitch>127||!Number.isFinite(note.start)||!Number.isFinite(note.duration)||note.duration<=0)continue;
    const start=note.start,end=Math.min(duration,note.start+note.duration);if(start>=duration||end<=start)continue;
    voices.push({start,end,frequency:440*2**((note.pitch-69)/12),velocity:Math.max(0,Math.min(1,Number(note.velocity)||.5)),gain:Math.max(0,Math.min(2,Number(track.gain)||.5)),wave:['sine','triangle','square','sawtooth'].includes(track.instrument)?track.instrument:'sawtooth',roleScale:/bass|pulse|drum/i.test(track.role??'')?1.5:1,phase:0});
  }
  voices.sort((a,b)=>a.start-b.start);
  const frames=Math.ceil(duration*sampleRate),dataBytes=frames*4;
  if(dataBytes+44>MAX_OUTPUT_BYTES)throw new RangeError('Preview WAV exceeds the configured 64 MiB output limit');
  const header=Buffer.alloc(44);header.write('RIFF',0);header.writeUInt32LE(dataBytes+36,4);header.write('WAVE',8);header.write('fmt ',12);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(2,22);header.writeUInt32LE(sampleRate,24);header.writeUInt32LE(sampleRate*4,28);header.writeUInt16LE(4,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(dataBytes,40);
  await mkdir(dirname(outputPath),{recursive:true});const file=await open(outputPath,'w',0o600);let cursor=0,active=[],voiceIndex=0;
  let energy=0,peak=0;
  try{
    await file.write(header);
    const chunkFrames=24_000;
    while(cursor<frames){
      if(signal?.aborted)throw signal.reason??new DOMException('Cancelled','AbortError');
      const count=Math.min(chunkFrames,frames-cursor),pcm=Buffer.allocUnsafe(count*4),chunkEnd=(cursor+count)/sampleRate;
      for(let i=0;i<count;i++){
        const time=(cursor+i)/sampleRate;
        while(voiceIndex<voices.length&&voices[voiceIndex].start<=time)active.push(voices[voiceIndex++]);
        let value=0;const next=[];
        for(const voice of active){
          if(time>=voice.end)continue;next.push(voice);
          const local=time-voice.start,remaining=voice.end-time;
          const envelope=Math.min(1,local/.008,remaining/.06),phase=voice.phase;voice.phase+=2*Math.PI*voice.frequency/sampleRate;
          let wave=voice.wave==='sine'?Math.sin(phase):voice.wave==='triangle'?2/Math.PI*Math.asin(Math.sin(phase)):voice.wave==='square'?(Math.sin(phase)>=0?1:-1):2*((phase/(2*Math.PI))%1)-1;
          value+=wave*voice.velocity*voice.gain*envelope*.075*voice.roleScale;
        }
        active=next;const sample=Math.tanh(value*1.7);energy+=sample*sample;peak=Math.max(peak,Math.abs(sample));const quantized=Math.max(-32768,Math.min(32767,Math.round(sample*32767)));pcm.writeInt16LE(quantized,i*4);pcm.writeInt16LE(quantized,i*4+2);
      }
      await file.write(pcm);cursor+=count;
    }
    return {path:outputPath,sizeBytes:dataBytes+44,durationSeconds:duration,sampleRate,channels:2,rms:frames?Math.sqrt(energy/frames):0,peak,renderer:'built-in-symbolic-preview',limitations:['Built-in oscillator preview; it does not use the private sample catalogue or claim a final mix/master.']};
  }catch(error){await file.close();throw error;}finally{try{await file.close();}catch{}}
}
