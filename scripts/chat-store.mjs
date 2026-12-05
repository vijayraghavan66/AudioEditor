import { randomUUID } from 'node:crypto';

const expose = row => row && ({ id: row.id, title: row.title, projectId: row.project_id,
  revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at });

/** SQLite-backed conversations and durable user/assistant message history. */
export function createChatStore(db, { now = () => new Date().toISOString() } = {}) {
  if (!db?.prepare) throw new TypeError('chat store requires a SQLite database');
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversation (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT, revision INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS conversation_updated_idx ON conversation(updated_at DESC);
    CREATE TABLE IF NOT EXISTS conversation_message (
      id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversation(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user','assistant','system')),
      text TEXT NOT NULL, asset_ids_json TEXT NOT NULL DEFAULT '[]', task_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS conversation_message_idx ON conversation_message(conversation_id,created_at);
  `);
  const row = db.prepare('SELECT * FROM conversation WHERE id=?');
  function create({ projectId = null, revision = 0, title = 'New conversation' } = {}) {
    const id = randomUUID(), time = now();
    db.prepare('INSERT INTO conversation (id,title,project_id,revision,created_at,updated_at) VALUES (?,?,?,?,?,?)')
      .run(id, title, projectId, revision, time, time);
    return expose(row.get(id));
  }
  function list(limit = 50) {
    return db.prepare('SELECT * FROM conversation ORDER BY updated_at DESC LIMIT ?')
      .all(Math.max(1, Math.min(100, limit))).map(expose);
  }
  function get(id) { return expose(row.get(id)); }
  function addMessage({ conversationId, role, text, assetIds = [], taskId = null }) {
    const convo = row.get(conversationId);
    if (!convo) return null;
    if (!['user','assistant','system'].includes(role) || typeof text !== 'string' || text.length > 8000) throw new TypeError('Invalid chat message');
    if (!Array.isArray(assetIds) || assetIds.length > 8 || assetIds.some(value => typeof value !== 'string')) throw new TypeError('Invalid message attachments');
    const id = randomUUID(), createdAt = now();
    db.prepare('INSERT INTO conversation_message (id,conversation_id,role,text,asset_ids_json,task_id,created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, conversationId, role, text, JSON.stringify(assetIds), taskId, createdAt);
    const title = convo.title === 'New conversation' && role === 'user'
      ? ((text.trim().replace(/\s+/g,' ').split(/(?<=[.!?])\s+/)[0] ?? '').slice(0, 72).trim() || (assetIds.length ? 'Score a video scene' : 'New conversation')) : convo.title;
    db.prepare('UPDATE conversation SET title=?,updated_at=? WHERE id=?').run(title, createdAt, conversationId);
    return { id, conversationId, role, text, assetIds, taskId, createdAt };
  }
  function messages(conversationId, limit = 200) {
    return db.prepare('SELECT * FROM conversation_message WHERE conversation_id=? ORDER BY created_at,rowid LIMIT ?')
      .all(conversationId, Math.max(1, Math.min(500, limit))).map(message => ({
        id: message.id, conversationId: message.conversation_id, role: message.role, text: message.text,
        assetIds: JSON.parse(message.asset_ids_json), taskId: message.task_id, createdAt: message.created_at,
      }));
  }
  function updateProject(conversationId, projectId, revision) {
    db.prepare('UPDATE conversation SET project_id=?,revision=?,updated_at=? WHERE id=?')
      .run(projectId, revision, now(), conversationId);
    return get(conversationId);
  }
  return { create, list, get, addMessage, messages, updateProject };
}
