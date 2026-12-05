import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ID = /^[a-z][a-z0-9._-]{0,63}$/;
const MAX_ENGINES = 16;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function parseModules(value) {
  if (value == null || value === '') return {};
  let modules = value;
  if (typeof value === 'string') {
    try { modules = JSON.parse(value); }
    catch { throw new TypeError('CINESCORE_COMPOSITION_ENGINE_MODULES must be a JSON object of engine IDs to local module paths'); }
  }
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) throw new TypeError('Composition engine modules must be an object');
  const entries = Object.entries(modules);
  if (entries.length > MAX_ENGINES) throw new RangeError(`At most ${MAX_ENGINES} composition engines may be configured`);
  for (const [id, path] of entries) {
    if (!ID.test(id) || ['deterministic-cpu', 'zcode-ai'].includes(id)) throw new TypeError(`Invalid or reserved composition engine ID: ${id}`);
    if (typeof path !== 'string' || !path.trim() || path.length > 2048 || path.includes('\0')) throw new TypeError(`Invalid module path for composition engine ${id}`);
  }
  return Object.fromEntries(entries);
}

function capabilitiesOf(adapter) {
  if (!Array.isArray(adapter.capabilities)) return [];
  return [...new Set(adapter.capabilities.filter(value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value)))].slice(0, 24);
}

/**
 * Load explicitly configured local engine adapters behind one symbolic-note contract.
 * An adapter exports createProvider({ provider }) and returns { generateNotes(input, context) }.
 * Modules are trusted local code; isolate heavyweight engines in their own local HTTP service.
 */
export async function loadCompositionEngineModules({ modules = process.env.CINESCORE_COMPOSITION_ENGINE_MODULES, cwd = process.cwd(), timeoutMs = 120_000 } = {}) {
  const paths = parseModules(modules);
  const engines = new Map();
  for (const [id, modulePath] of Object.entries(paths)) {
    const absolute = isAbsolute(modulePath) ? modulePath : resolve(cwd, modulePath);
    const loaded = await import(pathToFileURL(absolute).href);
    const factory = loaded.createProvider ?? loaded.default?.createProvider;
    if (typeof factory !== 'function') throw new TypeError(`Composition engine ${id} must export createProvider()`);
    const adapter = await factory({ provider: id });
    if (!adapter || typeof adapter.generateNotes !== 'function') throw new TypeError(`Composition engine ${id} must implement generateNotes(input, context)`);
    const engine = {
      id,
      name: typeof adapter.name === 'string' && adapter.name.trim() ? adapter.name.trim().slice(0, 100) : id,
      configured: true,
      capabilities: capabilitiesOf(adapter),
      async generateNotes(input, { signal, onProgress } = {}) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        const controller = new AbortController();
        const abort = () => controller.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
        signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => controller.abort(new Error('Composition engine timed out')), timeoutMs);
        timer.unref?.();
        let rejectAbort;
        const aborted = new Promise((_, reject) => { rejectAbort = reject; });
        const rejectForAbort = () => rejectAbort(controller.signal.reason ?? new DOMException('Aborted', 'AbortError'));
        controller.signal.addEventListener('abort', rejectForAbort, { once: true });
        try {
          const operation = Promise.resolve().then(() => adapter.generateNotes(structuredClone(input), {
            signal: controller.signal,
            onProgress: progress => onProgress?.(progress),
          }));
          const result = await Promise.race([operation, aborted]);
          let responseBytes = 0;
          try { responseBytes = Buffer.byteLength(JSON.stringify(result)); } catch { throw new TypeError(`Composition engine ${id} returned non-serializable symbolic tracks`); }
          if (result !== null && result !== undefined && (!Array.isArray(result) || result.length > 16 || responseBytes > MAX_RESPONSE_BYTES)) {
            throw new TypeError(`Composition engine ${id} returned an invalid or oversized symbolic-track response`);
          }
          return result ?? null;
        } finally {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          controller.signal.removeEventListener('abort', rejectForAbort);
        }
      },
    };
    engines.set(id, engine);
  }
  return engines;
}

export function publicCompositionEngines({ zcodeAi, modules = new Map() } = {}) {
  return [
    { id: 'deterministic-cpu', name: 'Deterministic CPU', configured: true, capabilities: ['plan', 'preview'] },
    { id: 'zcode-ai', name: 'zcode-ai', configured: zcodeAi?.configured === true, capabilities: zcodeAi?.configured ? ['compose', 'symbolic-notes'] : [] },
    ...[...modules.values()].map(({ id, name, configured, capabilities }) => ({ id, name, configured, capabilities })),
  ];
}
