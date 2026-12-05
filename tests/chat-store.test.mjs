import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createChatStore } from '../scripts/chat-store.mjs';

test('chat conversations and messages persist and retain project association', () => {
  const db = new DatabaseSync(':memory:');
  const chat = createChatStore(db, { now: (() => { let n=0; return () => `2026-01-01T00:00:0${n++}Z`; })() });
  const conversation = chat.create({ projectId:'project-1', revision:4 });
  const message = chat.addMessage({ conversationId:conversation.id, role:'user', text:'Make the reveal feel massive', assetIds:['a'.repeat(64)] });
  assert.equal(message.role, 'user');
  assert.equal(chat.get(conversation.id).title, 'Make the reveal feel massive');
  assert.deepEqual(chat.messages(conversation.id).map(value=>value.assetIds), [['a'.repeat(64)]]);
  assert.equal(chat.list()[0].projectId, 'project-1');
  chat.updateProject(conversation.id, 'project-2', 8);
  assert.equal(chat.get(conversation.id).revision, 8);
  db.close();
});

test('chat store rejects invalid roles and oversized message text', () => {
  const db = new DatabaseSync(':memory:');
  const chat = createChatStore(db), conversation = chat.create();
  assert.throws(() => chat.addMessage({conversationId:conversation.id,role:'developer',text:'x'}), /Invalid chat message/);
  assert.throws(() => chat.addMessage({conversationId:conversation.id,role:'user',text:'x'.repeat(8001)}), /Invalid chat message/);
  db.close();
});
