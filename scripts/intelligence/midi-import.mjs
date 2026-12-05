import { randomUUID } from 'node:crypto';
import { parseMidiTracks } from '../../public/formats.js';

const fallbackInstrument = family => ['Bass','Synth lead','Brass'].includes(family) ? 'sawtooth'
  : ['Strings','Ensemble','Pipe'].includes(family) ? 'triangle' : family === 'Percussive' ? 'square' : 'sine';

/** Convert an uploaded MIDI asset into bounded, reviewable DAW edit operations. */
export function planMidiImport(buffer, { offset = 0, mappings = [], maxOperations = 512 } = {}) {
  if (!(buffer instanceof ArrayBuffer) && !ArrayBuffer.isView(buffer)) throw new TypeError('MIDI data must be a binary buffer');
  if (!Number.isFinite(offset) || offset < 0 || offset > 86400) throw new RangeError('MIDI import offset must be between 0 and 86400 seconds');
  if (!Number.isInteger(maxOperations) || maxOperations < 1 || maxOperations > 512) throw new RangeError('MIDI import operation limit must be between 1 and 512');
  if (!Array.isArray(mappings) || mappings.length > 128) throw new TypeError('MIDI mappings must be a bounded array');
  const mappingByPart = new Map();
  for (const mapping of mappings) {
    if (!mapping || !Number.isInteger(mapping.program) || mapping.program < 0 || mapping.program > 127
      || !Number.isInteger(mapping.channel) || mapping.channel < 0 || mapping.channel > 15
      || !/^[a-f0-9]{64}$/.test(mapping.assetId ?? '') || !Number.isInteger(mapping.rootPitch)
      || mapping.rootPitch < 0 || mapping.rootPitch > 127) throw new TypeError('Each MIDI mapping needs a channel, program, registered audio asset ID, and root pitch');
    mappingByPart.set(`${mapping.channel}:${mapping.program}`, mapping);
  }
  const input = ArrayBuffer.isView(buffer) ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) : buffer;
  const parts = parseMidiTracks(input);
  if (!parts.length || parts.some(part => !part.notes.length)) throw new TypeError('MIDI file contains no complete note parts');
  if (parts.length > 64) throw new RangeError('MIDI import is limited to 64 program/channel parts');
  const noteCount = parts.reduce((total, part) => total + part.notes.length, 0);
  if (noteCount + parts.length > maxOperations) throw new RangeError(`MIDI import needs ${noteCount + parts.length} operations; limit is ${maxOperations}. Split the MIDI file into smaller sections.`);
  const tracks = parts.map(part => {
    const mapping = mappingByPart.get(`${part.channel}:${part.program}`);
    const track = {
      id: randomUUID(), name: `${part.trackName} · ${part.family} · ch ${part.channel + 1}`.slice(0, 120),
      kind: 'midi', instrument: mapping ? 'sample' : fallbackInstrument(part.family),
      midiProgram: part.program, midiChannel: part.channel, instrumentFamily: part.family,
      notes: part.notes.map(note => ({ ...note, start:note.start + offset })),
      ...(mapping ? { sampleMap:[{ pitch:mapping.rootPitch, asset:mapping.assetId }] } : {}),
    };
    return track;
  });
  const operations = tracks.flatMap(track => [
    { op:'add_track', id:track.id, name:track.name, kind:'midi', instrument:track.instrument,
      ...(track.sampleMap ? { sampleMap:track.sampleMap } : {}),
      midiProgram:track.midiProgram, midiChannel:track.midiChannel, instrumentFamily:track.instrumentFamily },
    ...track.notes.map(note => ({ op:'add_note', track:track.id, pitch:note.pitch,
      start:note.start, duration:note.duration, velocity:note.velocity })),
  ]);
  if (operations.length > maxOperations) throw new RangeError('MIDI import exceeds the atomic edit limit');
  return { tracks:tracks.map(({ notes, ...track }) => ({ ...track, noteCount:notes.length })), operations, noteCount, offset };
}
