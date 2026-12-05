import test from 'node:test';
import assert from 'node:assert/strict';
import { filmPlanDiffOperations, reviseFilmComposition } from '../scripts/intelligence/film-revision.mjs';

const plan={id:'plan-a',brief:{title:'Film cue',duration:20,bpm:120,cuePoints:[{name:'Villain entry',time:8}]},cuePoints:[{name:'Villain entry',time:8}],tracks:[
  {id:'bass',name:'Low pulse',role:'pulse',kind:'midi',instrument:'sawtooth',gain:.6,notes:[{id:'b1',pitch:40,start:8,duration:.4,velocity:.5},{id:'b2',pitch:42,start:15,duration:.4,velocity:.5}]},
  {id:'melody',name:'Reveal motif',role:'motif',kind:'midi',instrument:'triangle',gain:.7,notes:[{id:'m1',pitch:72,start:8,duration:.5,velocity:.7}]},
]};

test('targeted bass and drum edit preserves the existing melody and unrelated region',()=>{
  const result=reviseFilmComposition(plan,'At 8 seconds, keep the melody, make the bass drop heavier and change the drums',{seed:4});
  assert.notEqual(result.plan,plan);assert.equal(result.plan.tracks.find(track=>track.id==='melody').notes[0].pitch,72);
  assert.equal(result.plan.tracks.find(track=>track.id==='bass').notes.find(note=>note.id==='b2').pitch,42);
  assert.equal(result.plan.tracks.find(track=>track.id==='bass').notes.find(note=>note.id==='b1').pitch,28);
  assert.ok(result.plan.tracks.some(track=>track.role==='percussion'));
  assert.deepEqual(result.changeSet.preservedTrackIds,['melody']);
  assert.equal(result.changeSet.method,'bounded-structured-edit');
});

test('cue matching and unsupported requests are explicit',()=>{
  const result=reviseFilmComposition(plan,'Make the villain entry more powerful',{cues:[{id:'villain',title:'Villain entry',timeSeconds:8,description:'A figure enters'}]});
  assert.equal(result.changeSet.matchedCue.id,'villain');
  assert.throws(()=>reviseFilmComposition(plan,'Make it more energetic'),/could not identify a targeted musical edit/);
});

test('applied score revisions produce only note edits and added percussion, preserving unedited tracks',()=>{
  const before={schemaVersion:1,...plan,cuePoints:plan.cuePoints};
  const revised=reviseFilmComposition(before,'At 8 seconds make the bass heavier and add drums');
  const operations=filmPlanDiffOperations(before,revised.plan);
  assert.ok(operations.some(operation=>operation.op==='edit_note'&&operation.track==='bass'));
  assert.ok(operations.some(operation=>operation.op==='add_track'&&operation.name==='Cinematic drums'));
  assert.ok(operations.every(operation=>operation.track!=='melody'));
  assert.ok(operations.length<=21);
});
