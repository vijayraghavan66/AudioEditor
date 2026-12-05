import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyChatFile, escapeText, formatTime, suggestedConversationTitle, taskProgressPercent } from '../public/chat-workspace.js';

test('chat formatting handles scene timestamps and invalid media metadata', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(125.9), '2:05');
  assert.equal(formatTime(Number.NaN), '–:––');
  assert.equal(formatTime(-2), '–:––');
});

test('chat text escaping protects message-derived HTML strings', () => {
  assert.equal(escapeText(`<script title="x">'&</script>`), '&lt;script title=&quot;x&quot;&gt;&#39;&amp;&lt;/script&gt;');
});

test('chat attachments classify common video, audio and MIDI formats',()=>{
  assert.equal(classifyChatFile({name:'scene.MOV',type:''}),'video');
  assert.equal(classifyChatFile({name:'ref.wav',type:'audio/wav'}),'audio');
  assert.equal(classifyChatFile({name:'score.mid',type:'application/octet-stream'}),'midi');
  assert.equal(classifyChatFile({name:'notes.txt',type:'text/plain'}),null);
});

test('conversation titles use a compact first prompt without losing safe text',()=>{
  assert.equal(suggestedConversationTitle('  Make a mass BGM   for this scene! Refine it later'), 'Make a mass BGM for this scene');
  assert.equal(suggestedConversationTitle(''), 'New composition');
  assert.ok(suggestedConversationTitle('A very long first sentence '.repeat(5)).length<=44);
});

test('task progress accepts fractional, percentage and durable progress records',()=>{
  assert.equal(taskProgressPercent({progress:.5}),50);
  assert.equal(taskProgressPercent({progress:74}),74);
  assert.equal(taskProgressPercent({progress:{completed:.25}}),25);
  assert.equal(taskProgressPercent({progress:200}),100);
  assert.equal(taskProgressPercent({}),0);
});
