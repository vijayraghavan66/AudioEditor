import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeText, formatTime } from '../public/chat-workspace.js';

test('chat formatting handles scene timestamps and invalid media metadata', () => {
  assert.equal(formatTime(0), '0:00');
  assert.equal(formatTime(125.9), '2:05');
  assert.equal(formatTime(Number.NaN), '–:––');
  assert.equal(formatTime(-2), '–:––');
});

test('chat text escaping protects message-derived HTML strings', () => {
  assert.equal(escapeText(`<script title="x">'&</script>`), '&lt;script title=&quot;x&quot;&gt;&#39;&amp;&lt;/script&gt;');
});
