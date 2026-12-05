import test from 'node:test';
import assert from 'node:assert/strict';
import { createFilmCueSheet } from '../scripts/intelligence/film-cue-sheet.mjs';

test('cue sheet uses scene boundaries without inventing visual meaning', () => {
  const sheet=createFilmCueSheet({durationSeconds:5,scenes:[{startSeconds:0},{startSeconds:2}],visionStatus:'unavailable'});
  assert.equal(sheet.cues[1].title,'Detected scene transition');
  assert.equal(sheet.cues[1].source,'scene-boundary-heuristic');
  assert.equal(sheet.cues[1].musicalIntent,null);
  assert.match(sheet.limitations[0],/No visual scene interpretation/);
});

test('cue sheet creates conservative intent from timestamp-grounded observations', () => {
  const sheet=createFilmCueSheet({durationSeconds:10,scenes:[{startSeconds:0}],visionStatus:'available',observations:[{
    timestampSeconds:4.5,scene:'A fighter enters frame',actions:['walks into the room'],emotion:'tense',confidence:.82,evidence:'A person steps into frame.',
  }]});
  const cue=sheet.cues.find(value=>value.source==='vision-observation');
  assert.equal(cue.timeSeconds,4.5); assert.equal(cue.kind,'entrance');
  assert.equal(cue.musicalIntent.energy,'rising');
  assert.equal(cue.editable,true);
});
