import { randomUUID } from 'node:crypto';

const MAX_ATTEMPTS = 3;
const safeError = () => 'Composition provider failed. Check the local provider logs and retry.';
const parse = value => value == null ? null : JSON.parse(value);

function publicTask(row) {
  if (!row) return null;
  return {
    id: row.id, idempotencyKey: row.idempotency_key, status: row.status,
    createdAt: row.created_at, updatedAt: row.updated_at, provider: row.provider,
    attempts: row.attempts, progress: parse(row.progress_json) ?? {},
    request: parse(row.request_json), proposal: parse(row.proposal_json),
    baseRevision: row.base_revision, appliedRevision: row.applied_revision,
    error: row.error, nextRetryAt: row.next_retry_at,
  };
}

/** Durable single-process composition queue. Generation produces a proposal; only approve() applies it. */
export function createTaskRunner({ db, generate, apply, getRevision, now = () => new Date().toISOString(), retryDelayMs = 250, maxAttempts = MAX_ATTEMPTS } = {}) {
  if (!db?.prepare || typeof generate !== 'function' || typeof apply !== 'function' || typeof getRevision !== 'function') {
    throw new TypeError('task runner requires db, generate, apply and getRevision');
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_composition_task (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT UNIQUE,
      status TEXT NOT NULL CHECK (status IN ('queued','running','retry_wait','review','applying','applied','cancelled','failed','interrupted')),
      provider TEXT NOT NULL,
      request_json TEXT NOT NULL,
      proposal_json TEXT,
      progress_json TEXT NOT NULL DEFAULT '{}',
      base_revision INTEGER NOT NULL,
      applied_revision INTEGER,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ai_composition_task_status_idx ON ai_composition_task(status, created_at);
  `);
  const getById = db.prepare('SELECT * FROM ai_composition_task WHERE id=?');
  const getByKey = db.prepare('SELECT * FROM ai_composition_task WHERE idempotency_key=?');
  const insert = db.prepare(`INSERT INTO ai_composition_task
    (id,idempotency_key,status,provider,request_json,base_revision,created_at,updated_at)
    VALUES (?,?, 'queued', ?, ?, ?, ?, ?)`);
  const updateStatus = db.prepare('UPDATE ai_composition_task SET status=?, updated_at=?, error=?, next_retry_at=? WHERE id=?');
  const controllers = new Map(), activeRuns = new Set();
  let scheduled = false, closed = false, retryTimer = null;

  function get(id) { return publicTask(getById.get(id)); }
  function list({ limit = 50 } = {}) {
    const count = Math.max(1, Math.min(100, Number.isInteger(limit) ? limit : 50));
    return db.prepare('SELECT * FROM ai_composition_task ORDER BY created_at DESC LIMIT ?').all(count).map(publicTask);
  }

  function schedule() {
    if (scheduled || closed) return;
    scheduled = true;
    setImmediate(() => { scheduled = false; void drain(); });
  }

  function armRetryTimer() {
    clearTimeout(retryTimer); retryTimer=null;
    if (closed) return;
    const next=db.prepare("SELECT MIN(next_retry_at) AS at FROM ai_composition_task WHERE status='retry_wait' AND next_retry_at IS NOT NULL").get().at;
    if (!next) return;
    const delay=Math.max(0,Math.min(2_147_483_647,Date.parse(next)-Date.now()));
    retryTimer=setTimeout(()=>{
      retryTimer=null;
      db.prepare("UPDATE ai_composition_task SET status='queued', next_retry_at=NULL, updated_at=? WHERE status='retry_wait' AND next_retry_at <= ?")
        .run(now(), now());
      schedule(); armRetryTimer();
    },delay);
    retryTimer.unref?.();
  }

  async function run(task) {
    const controller = new AbortController();
    controllers.set(task.id, controller);
    db.prepare("UPDATE ai_composition_task SET status='running', attempts=attempts+1, updated_at=?, error=NULL, next_retry_at=NULL WHERE id=? AND status IN ('queued','retry_wait')")
      .run(now(), task.id);
    try {
      const current = get(task.id);
      const proposal = await generate(current.request, {
        signal: controller.signal,
        onProgress: progress => db.prepare('UPDATE ai_composition_task SET progress_json=?, updated_at=? WHERE id=? AND status=\'running\'')
          .run(JSON.stringify(progress ?? {}), now(), task.id),
      });
      if (controller.signal.aborted) throw controller.signal.reason ?? new DOMException('Cancelled', 'AbortError');
      if (!proposal || !Array.isArray(proposal.operations) || proposal.operations.length < 1 || proposal.operations.length > 512) {
        throw new TypeError('Generator returned an invalid composition proposal');
      }
      db.prepare("UPDATE ai_composition_task SET status='review', proposal_json=?, progress_json=?, updated_at=?, error=NULL WHERE id=? AND status='running'")
        .run(JSON.stringify(proposal), JSON.stringify({ phase: 'awaiting-human-review', completed: 1 }), now(), task.id);
    } catch (error) {
      const current = get(task.id);
      if (controller.signal.aborted) {
        updateStatus.run('cancelled', now(), null, null, task.id);
      } else if (current.attempts < maxAttempts) {
        const delay = retryDelayMs * (2 ** Math.max(0, current.attempts - 1));
        const retryAt = new Date(Date.now() + delay).toISOString();
        db.prepare("UPDATE ai_composition_task SET status='retry_wait', updated_at=?, next_retry_at=?, error=? WHERE id=?")
          .run(now(), retryAt, safeError(), task.id);
        armRetryTimer();
      } else {
        console.error(`[ai-task] provider generation failed (${error?.name ?? 'Error'})`);
        updateStatus.run('failed', now(), safeError(), null, task.id);
      }
    } finally {
      controllers.delete(task.id);
    }
  }

  async function drain() {
    if (closed) return;
    const next = db.prepare("SELECT * FROM ai_composition_task WHERE status='queued' ORDER BY created_at LIMIT 1").get();
    if (!next) return;
    const pending=run(next);
    activeRuns.add(pending);
    try { await pending; } finally { activeRuns.delete(pending); }
    if (db.prepare("SELECT 1 FROM ai_composition_task WHERE status='queued' LIMIT 1").get()) schedule();
  }

  function create({ request, provider = 'zcode-ai', baseRevision, idempotencyKey = null } = {}) {
    if (!request || typeof request !== 'object' || Array.isArray(request)) throw new TypeError('task request must be an object');
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 0) throw new TypeError('baseRevision must be a non-negative integer');
    if (typeof provider !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(provider)) throw new TypeError('Invalid provider id');
    if (idempotencyKey !== null && (typeof idempotencyKey !== 'string' || !/^[\w.:/-]{1,128}$/.test(idempotencyKey))) throw new TypeError('Invalid idempotency key');
    const serialized = JSON.stringify(request);
    if (Buffer.byteLength(serialized) > 64 * 1024) throw new RangeError('Task request exceeds 64 KiB');
    if (idempotencyKey) {
      const existing = getByKey.get(idempotencyKey);
      if (existing) {
        if (existing.request_json !== serialized || existing.provider !== provider || existing.base_revision !== baseRevision) {
          throw new Error('Idempotency key was already used for a different task request');
        }
        return publicTask(existing);
      }
    }
    const stamp = now(), id = randomUUID();
    try { insert.run(id, idempotencyKey, provider, serialized, baseRevision, stamp, stamp); }
    catch (error) {
      if (error.code === 'ERR_SQLITE_CONSTRAINT_UNIQUE' && idempotencyKey) {
        const existing=getByKey.get(idempotencyKey);
        if (existing && existing.request_json===serialized && existing.provider===provider && existing.base_revision===baseRevision) return publicTask(existing);
        if (existing) throw new Error('Idempotency key was already used for a different task request');
      }
      throw error;
    }
    schedule();
    return get(id);
  }

  function cancel(id) {
    const task = get(id);
    if (!task) return null;
    if (['review','applying','applied','cancelled','failed','interrupted'].includes(task.status)) return task;
    const controller = controllers.get(id);
    if (controller) controller.abort(new DOMException('Cancelled by user', 'AbortError'));
    updateStatus.run('cancelled', now(), null, null, id);
    return get(id);
  }

  async function approve(id, { approved, revision } = {}) {
    if (approved !== true) throw new TypeError('Human approval is required');
    const task = get(id);
    if (!task) return null;
    if (task.status !== 'review') throw new Error(`Task is not awaiting review (status: ${task.status})`);
    if (!Number.isSafeInteger(revision) || revision !== task.baseRevision) throw new Error(`Review revision must match proposal revision r${task.baseRevision}`);
    if (getRevision() !== task.baseRevision) throw new Error('The arrangement changed after this proposal. Recreate it against the current revision.');
    const claimed = db.prepare("UPDATE ai_composition_task SET status='applying', updated_at=? WHERE id=? AND status='review'").run(now(), id);
    if (claimed.changes !== 1) throw new Error('Task approval was already claimed');
    try {
      const result = await apply(task.proposal, task.baseRevision);
      db.prepare("UPDATE ai_composition_task SET status='applied', applied_revision=?, updated_at=?, error=NULL WHERE id=? AND status='applying'")
        .run(result.revision, now(), id);
    } catch (error) {
      // Applying is intentionally not retried: a crash after project commit must not duplicate edits.
      db.prepare("UPDATE ai_composition_task SET status='interrupted', updated_at=?, error=? WHERE id=? AND status='applying'")
        .run(now(), 'Apply outcome is uncertain; inspect Activity before retrying.', id);
      throw error;
    }
    return get(id);
  }

  function recover() {
    db.prepare("UPDATE ai_composition_task SET status='queued', updated_at=?, error=NULL WHERE status='running' AND attempts < ?")
      .run(now(), maxAttempts);
    db.prepare("UPDATE ai_composition_task SET status='failed', updated_at=?, error=? WHERE status='running' AND attempts >= ?")
      .run(now(), 'Generation stopped after the studio restarted and the retry limit was reached.', maxAttempts);
    db.prepare("UPDATE ai_composition_task SET status='interrupted', updated_at=?, error=? WHERE status='applying'")
      .run(now(), 'Studio restarted during apply. Inspect Activity to determine whether edits committed.');
    const retry = db.prepare("UPDATE ai_composition_task SET status='queued', updated_at=?, next_retry_at=NULL WHERE status='retry_wait' AND (next_retry_at IS NULL OR next_retry_at <= ?)");
    retry.run(now(), now());
    schedule(); armRetryTimer();
  }

  function retry(id) {
    const task = get(id);
    if (!task) return null;
    if (!['failed','interrupted'].includes(task.status)) throw new Error(`Task cannot be retried from ${task.status}`);
    db.prepare("UPDATE ai_composition_task SET status='queued', attempts=0, progress_json='{}', proposal_json=NULL, error=NULL, next_retry_at=NULL, updated_at=? WHERE id=?")
      .run(now(), id);
    schedule();
    return get(id);
  }

  async function close() {
    closed = true;
    clearTimeout(retryTimer);
    for (const controller of controllers.values()) controller.abort(new DOMException('Studio shutting down', 'AbortError'));
    await Promise.allSettled([...activeRuns]);
  }

  return { create, get, list, cancel, approve, retry, recover, close, drain };
}
