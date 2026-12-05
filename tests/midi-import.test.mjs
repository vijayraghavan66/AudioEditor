import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMidiTracks } from '../public/formats.js';
import { planMidiImport } from '../scripts/intelligence/midi-import.mjs';

function chunk(name, bytes) {
  const size = bytes.length;
  return [...name].map(char => char.charCodeAt(0)).concat([(size>>>24)&255,(size>>>16)&255,(size>>>8)&255,size&255], bytes);
}

function fixture() {
  const lead = [0,255,3,4,76,101,97,100, 0,0xc0,40, 0,0x90,67,100, 0x83,0x60,0x80,67,0, 0,255,47,0];
  const drums = [0,0xc9,0, 0,0x99,36,127, 0x83,0x60,0x89,36,0, 0,255,47,0];
  const bytes = [77,84,104,100,0,0,0,6,0,1,0,2,1,224].concat(chunk('MTrk',lead),chunk('MTrk',drums));
  return Uint8Array.from(bytes).buffer;
}

test('imports MIDI as separate named instrument and percussion channel groups', () => {
  const parts = parseMidiTracks(fixture());
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map(part => [part.trackName,part.channel,part.program,part.family]), [
    ['Lead',0,40,'Strings'],
    ['MIDI Track 2',9,0,'Percussive'],
  ]);
  assert.deepEqual(parts.map(part => part.notes.map(note => [note.pitch,note.start,note.duration])), [
    [[67,0,.5]],
    [[36,0,.5]],
  ]);
});

test('rejects malformed headers and unsupported SMPTE timing', () => {
  assert.throws(() => parseMidiTracks(new ArrayBuffer(8)), /Not a MIDI file/);
  const invalid = fixture();
  new DataView(invalid).setUint16(12,0xe728);
  assert.throws(() => parseMidiTracks(invalid), /ticks per quarter/);
});

test('prepares editable, revision-safe parts and maps an explicitly selected local sample', () => {
  const assetId='a'.repeat(64);
  const prepared=planMidiImport(fixture(),{offset:2,mappings:[{program:40,channel:0,assetId,rootPitch:60}]});
  assert.equal(prepared.tracks.length,2);
  assert.equal(prepared.noteCount,2);
  assert.equal(prepared.operations.length,4);
  const lead=prepared.operations.find(operation=>operation.op==='add_track'&&operation.midiChannel===0);
  assert.equal(lead.instrument,'sample');
  assert.deepEqual(lead.sampleMap,[{pitch:60,asset:assetId}]);
  assert.equal(lead.instrumentFamily,'Strings');
  assert.equal(prepared.operations.find(operation=>operation.op==='add_note'&&operation.track===lead.id).start,2);
});

test('bounds atomic import size and rejects malformed sample mappings', () => {
  assert.throws(()=>planMidiImport(fixture(),{maxOperations:1}),/needs 4 operations/);
  assert.throws(()=>planMidiImport(fixture(),{mappings:[{program:128,channel:0,assetId:'a'.repeat(64),rootPitch:60}]}),/Each MIDI mapping/);
});
