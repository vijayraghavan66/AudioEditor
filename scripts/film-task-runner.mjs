import { randomUUID } from 'node:crypto';

const safeError = 'Video analysis did not complete. Check local provider logs and retry.';
const decode = value => value == null ? null : JSON.parse(value);

function expose(row) {
  if (!row) return null;
  return {
    id: row.id, conversationId: row.conversation_id, idempotencyKey: row.idempotency_key,
    status: row.status, phase: row.phase, progress: decode(row.progress_json) ?? {},
    request: decode(row.request_json), result: decode(row.result_json), error: row.error,
    attempts: row.attempts, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** Persistent, cancellable video-analysis queue. It never edits a project by itself. */
export function createFilmTaskRunner({ db, analyze, now = () => new Date().toISOString() } = {}) {
  if (!db?.prepare || typeof analyze !== 'function') throw new TypeError('film task runner requires db and analyze');
  db.exec(`
    CREATE TABLE IF NOT EXISTS film_task (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      idempotency_key TEXT,
      status TEXT NOT NULL CHECK(status IN ('queued','running','completed','cancelled','failed','interrupted')),
      phase TEXT NOT NULL DEFAULT 'queued',
      request_json TEXT NOT NULL,
      progress_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(conversation_id,idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS film_task_status_idx ON film_task(status,created_at);
    CREATE INDEX IF NOT EXISTS film_task_conversation_idx ON film_task(conversation_id,created_at);
  `);
  const byId = db.prepare('SELECT * FROM film_task WHERE id=?');
  const controllers = new Map(), active = new Set();
  let scheduled = false, closed = false;

  const get = id => expose(byId.get(id));
  function list(conversationId, limit = 30) {
    return db.prepare('SELECT * FROM film_task WHERE conversation_id=? ORDER BY created_at DESC LIMIT ?')
      .all(conversationId, Math.max(1, Math.min(100, limit))).map(expose);
  }
  function schedule() {
    if (scheduled || closed) return;
    scheduled = true;
    setImmediate(() => { scheduled = false; void drain(); });
  }
  async function run(row) {
    const controller = new AbortController();
    controllers.set(row.id, controller);
    db.prepare("UPDATE film_task SET status='running', phase='validating-video', attempts=attempts+1, updated_at=?, error=NULL WHERE id=? AND status='queued'")
      .run(now(), row.id);
    try {
      const task = get(row.id);
      const result = await analyze({ ...task.request, taskId:task.id, conversationId:task.conversationId }, {
        signal: controller.signal,
        onProgress: progress => {
          const value = progress && typeof progress === 'object' ? progress : {};
          db.prepare("UPDATE film_task SET phase=?, progress_json=?, updated_at=? WHERE id=? AND status='running'")
            .run(typeof value.phase === 'string' ? value.phase.slice(0, 64) : 'analyzing', JSON.stringify(value), now(), row.id);
        },
      });
      if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException('Cancelled', 'AbortError');
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new TypeError('Video analyzer returned invalid output');
      db.prepare("UPDATE film_task SET status='completed', phase='complete', progress_json=?, result_json=?, updated_at=?, error=NULL WHERE id=? AND status='running'")
        .run(JSON.stringify({ phase: 'complete', completed: 1 }), JSON.stringify(result), now(), row.id);
    } catch (error) {
      if (controller.signal.aborted) {
        db.prepare("UPDATE film_task SET status='cancelled', phase='cancelled', updated_at=?, error=NULL WHERE id=?")
          .run(now(), row.id);
      } else {
        console.error(`[film-task] analysis failed (${error?.name ?? 'Error'})`);
        if(process.env.CINESCORE_DEBUG_FILM==='1')console.error(String(error?.stack??error).slice(0,4000));
        db.prepare("UPDATE film_task SET status='failed', phase='failed', updated_at=?, error=? WHERE id=? AND status='running'")
          .run(now(), safeError, row.id);
      }
    } finally { controllers.delete(row.id); }
  }
  async function drain() {
    if (closed) return;
    const row = db.prepare("SELECT * FROM film_task WHERE status='queued' ORDER BY created_at LIMIT 1").get();
    if (!row) return;
    const running = run(row); active.add(running);
    try { await running; } finally { active.delete(running); }
    if (db.prepare("SELECT 1 FROM film_task WHERE status='queued' LIMIT 1").get()) schedule();
  }
  function create({ conversationId, request, idempotencyKey = null } = {}) {
    if (typeof conversationId !== 'string' || !/^[a-f0-9-]{36}$/.test(conversationId)) throw new TypeError('Invalid conversation ID');
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw new TypeError('Task request must be an object');
    if (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || !/^[\w.:/-]{1,128}$/.test(idempotencyKey))) throw new TypeError('Invalid idempotency key');
    const requestJson = JSON.stringify(request);
    if (Buffer.byteLength(requestJson) > 32 * 1024) throw new RangeError('Video task request exceeds 32 KiB');
    if (idempotencyKey) {
      const existing = db.prepare('SELECT * FROM film_task WHERE conversation_id=? AND idempotency_key=?').get(conversationId, idempotencyKey);
      if (existing) {
        if (existing.request_json !== requestJson) throw new Error('Idempotency key was already used for a different video task');
        return expose(existing);
      }
    }
    const stamp = now(), id = randomUUID();
    db.prepare(`INSERT INTO film_task (id,conversation_id,idempotency_key,status,phase,request_json,created_at,updated_at)
      VALUES (?,?,?,'queued','queued',?,?,?)`).run(id, conversationId, idempotencyKey, requestJson, stamp, stamp);
    schedule();
    return get(id);
  }
  function cancel(id) {
    const task = get(id);
    if (!task || !['queued','running'].includes(task.status)) return task;
    controllers.get(id)?.abort(new DOMException('Cancelled by user', 'AbortError'));
    db.prepare("UPDATE film_task SET status='cancelled',phase='cancelled',updated_at=? WHERE id=? AND status IN ('queued','running')").run(now(), id);
    return get(id);
  }
  function recover() {
    db.prepare("UPDATE film_task SET status='interrupted',phase='interrupted',updated_at=?,error=? WHERE status='running'")
      .run(now(), 'Analysis was interrupted when CineScore restarted. Retry to continue.');
    schedule();
  }
  function retry(id) {
    const task = get(id);
    if (!task) return null;
    if (!['failed','interrupted'].includes(task.status)) throw new Error(`Video task cannot retry from ${task.status}`);
    db.prepare("UPDATE film_task SET status='queued',phase='queued',progress_json='{}',result_json=NULL,error=NULL,updated_at=? WHERE id=?").run(now(), id);
    schedule();
    return get(id);
  }
  async function close() {
    closed = true;
    for (const controller of controllers.values()) controller.abort(new DOMException('CineScore shutting down', 'AbortError'));
    await Promise.allSettled([...active]);
  }
  return { create, get, list, cancel, retry, recover, close, drain };
}
