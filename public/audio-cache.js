const DEFAULT_MAX_BYTES = 128 * 1024 * 1024;
const DEFAULT_CONCURRENCY = 2;

/** Shared, sample-rate-aware decoded PCM cache with bounded decode work and LRU retention. */
export class AudioDecodeCache {
  #entries = new Map();
  #pending = new Map();
  #queue = [];
  #running = 0;
  #bytes = 0;
  #generation = new Map();

  constructor({ maxBytes = DEFAULT_MAX_BYTES, concurrency = DEFAULT_CONCURRENCY, fetcher = (...args) => globalThis.fetch(...args) } = {}) {
    this.maxBytes = Math.max(0, maxBytes);
    this.concurrency = Math.max(1, Math.floor(concurrency));
    this.fetcher = fetcher;
  }

  get retainedBytes() { return this.#bytes; }
  get pendingCount() { return this.#pending.size; }

  decode(assetId, context) {
    const id = String(assetId), rate = context.sampleRate, key = `${rate}:${id}`;
    const hit = this.#entries.get(key);
    if (hit) { this.#entries.delete(key); this.#entries.set(key, hit); return Promise.resolve(hit.buffer); }
    if (this.#pending.has(key)) return this.#pending.get(key).promise;
    const generation = this.#generation.get(id) ?? 0;
    let resolve, reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    const job = { id, key, generation, context, promise, resolve, reject };
    this.#pending.set(key, job);
    this.#queue.push(job);
    this.#drain();
    return promise;
  }

  invalidate(assetId) {
    const id = String(assetId);
    this.#generation.set(id, (this.#generation.get(id) ?? 0) + 1);
    for (const [key, entry] of this.#entries) if (entry.id === id) { this.#entries.delete(key); this.#bytes -= entry.bytes; }
    for (const [key, job] of this.#pending) if (job.id === id) this.#pending.delete(key);
  }

  #drain() {
    while (this.#running < this.concurrency && this.#queue.length) {
      const job = this.#queue.shift();
      this.#running++;
      (async () => {
        try {
          const response = await this.fetcher(`/api/assets/${encodeURIComponent(job.id)}`);
          if (!response.ok) throw new Error(`Could not load audio asset ${job.id} (HTTP ${response.status})`);
          const buffer = await job.context.decodeAudioData(await response.arrayBuffer());
          if ((this.#generation.get(job.id) ?? 0) === job.generation) this.#retain(job.key, job.id, buffer);
          job.resolve(buffer);
        } catch (error) { job.reject(error); }
        finally {
          if (this.#pending.get(job.key) === job) this.#pending.delete(job.key);
          this.#running--;
          this.#drain();
        }
      })();
    }
  }

  #retain(key, id, buffer) {
    const bytes = buffer.numberOfChannels * buffer.length * 4;
    if (bytes > this.maxBytes || this.maxBytes === 0) return;
    const old = this.#entries.get(key);
    if (old) { this.#entries.delete(key); this.#bytes -= old.bytes; }
    this.#entries.set(key, { id, buffer, bytes }); this.#bytes += bytes;
    while (this.#bytes > this.maxBytes) {
      const [oldKey, entry] = this.#entries.entries().next().value;
      this.#entries.delete(oldKey); this.#bytes -= entry.bytes;
    }
  }
}

export const sharedAudioCache = new AudioDecodeCache();
export const decodeAudioAsset = (id, context) => sharedAudioCache.decode(id, context);
export const invalidateAudioAsset = id => sharedAudioCache.invalidate(id);
