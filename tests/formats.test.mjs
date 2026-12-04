import test from 'node:test';
import assert from 'node:assert/strict';
import {parseMidi,writeMidi,encodeWav} from '../public/formats.js';
test('MIDI roundtrip preserves timing and pitch at non-default tempo',()=>{const src=[{start:.5,duration:.25,pitch:38,velocity:.8},{start:.75,duration:.5,pitch:70,velocity:1}];const b=parseMidi(writeMidi(src,105).buffer);for(let i=0;i<b.length;i++){assert.equal(b[i].pitch,src[i].pitch);for(const key of ['start','duration','velocity'])assert.ok(Math.abs(b[i][key]-src[i][key])<.005);}});
test('WAV encodes stereo 48 kHz and signed 24-bit PCM',()=>{const a=[Float32Array.of(0,1),Float32Array.of(-1,.5)],wav=encodeWav({numberOfChannels:2,length:2,sampleRate:48000,getChannelData:i=>a[i]}),d=new DataView(wav),b=new Uint8Array(wav);assert.equal(d.getUint16(22,true),2);assert.equal(d.getUint32(24,true),48000);assert.equal(d.getUint16(34,true),24);assert.deepEqual([...b.slice(44)],[0,0,0,0,0,128,255,255,127,0,0,64]);});
