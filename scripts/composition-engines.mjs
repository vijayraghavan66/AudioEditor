import { isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

const ID = /^[a-z][a-z0-9._-]{0,63}$/;
const MAX_ENGINES = 16;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_STDERR_BYTES = 64 * 1024;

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

function parseCommands(value) {
  if (value == null || value === '') return {};
  let commands = value;
  if (typeof value === 'string') {
    try { commands = JSON.parse(value); }
    catch { throw new TypeError('CINESCORE_COMPOSITION_ENGINE_COMMANDS must be a JSON object of engine IDs to CLI configurations'); }
  }
  if (!commands || typeof commands !== 'object' || Array.isArray(commands)) throw new TypeError('Composition engine commands must be an object');
  const entries = Object.entries(commands);
  if (entries.length > MAX_ENGINES) throw new RangeError(`At most ${MAX_ENGINES} composition engines may be configured`);
  for (const [id, config] of entries) {
    if (!ID.test(id) || ['deterministic-cpu', 'zcode-ai'].includes(id)) throw new TypeError(`Invalid or reserved composition engine ID: ${id}`);
    if (!config || typeof config !== 'object' || Array.isArray(config) || typeof config.command !== 'string' || !config.command.trim() || config.command.length > 2048 || config.command.includes('\0')) throw new TypeError(`Invalid CLI command for composition engine ${id}`);
    if (config.args != null && (!Array.isArray(config.args) || config.args.length > 64 || config.args.some(arg => typeof arg !== 'string' || arg.length > 2048 || arg.includes('\0')))) throw new TypeError(`Invalid CLI arguments for composition engine ${id}`);
    if (config.cwd != null && (typeof config.cwd !== 'string' || config.cwd.length > 2048 || config.cwd.includes('\0'))) throw new TypeError(`Invalid working directory for composition engine ${id}`);
    if (config.env != null && (!Array.isArray(config.env) || config.env.length > 32 || config.env.some(name => typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))) throw new TypeError(`Invalid environment allowlist for composition engine ${id}`);
    if (config.name != null && (typeof config.name !== 'string' || config.name.length > 100)) throw new TypeError(`Invalid display name for composition engine ${id}`);
    if (config.capabilities != null && !Array.isArray(config.capabilities)) throw new TypeError(`Invalid capabilities for composition engine ${id}`);
  }
  return Object.fromEntries(entries);
}

function createCliAdapter(id, config, cwd) {
  const executable = config.command;
  const args = config.args ?? [];
  const workingDirectory = config.cwd ? resolve(cwd, config.cwd) : cwd;
  const allowed = new Set(['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'VIRTUAL_ENV', ...(config.env ?? [])]);
  const env = Object.fromEntries([...allowed].filter(name => typeof process.env[name] === 'string').map(name => [name, process.env[name]]));
  return {
    name: config.name || id,
    capabilities: config.capabilities ?? ['compose', 'symbolic-notes'],
    generateNotes(input, { signal } = {}) {
      return new Promise((resolveResult, reject) => {
        if (signal?.aborted) return reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
        const child = spawn(executable, args, { cwd: workingDirectory, env, shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
        const stdout = [];
        const stderr = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let settled = false;
        let killTimer;
        const cleanup = () => {
          signal?.removeEventListener('abort', abort);
        };
        const finish = (error, value) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) reject(error); else resolveResult(value);
        };
        const terminate = () => {
          child.kill('SIGTERM');
          if (!killTimer) {
            killTimer = setTimeout(() => child.kill('SIGKILL'), 500);
            killTimer.unref?.();
          }
        };
        const abort = () => {
          const reason = signal?.reason ?? new DOMException('Aborted', 'AbortError');
          terminate();
          finish(reason);
        };
        signal?.addEventListener('abort', abort, { once: true });
        child.once('error', error => finish(new Error(`Composition engine ${id} could not start: ${error.message}`)));
        child.stdout.on('data', chunk => {
          stdoutBytes += chunk.length;
          if (stdoutBytes > MAX_RESPONSE_BYTES) {
            terminate();
            finish(new RangeError(`Composition engine ${id} CLI output exceeded ${MAX_RESPONSE_BYTES} bytes`));
          } else stdout.push(chunk);
        });
        child.stderr.on('data', chunk => {
          stderrBytes += chunk.length;
          if (stderrBytes <= MAX_STDERR_BYTES) stderr.push(chunk);
        });
        child.once('close', (code, childSignal) => {
          if (killTimer) clearTimeout(killTimer);
          if (settled) return;
          if (code !== 0) {
            const detail = Buffer.concat(stderr).toString('utf8').trim().slice(-2000);
            return finish(new Error(`Composition engine ${id} CLI exited ${code ?? childSignal}${detail ? `: ${detail}` : ''}`));
          }
          try { finish(null, JSON.parse(Buffer.concat(stdout).toString('utf8'))); }
          catch { finish(new TypeError(`Composition engine ${id} CLI must write one JSON symbolic-track response to stdout`)); }
        });
        child.stdin.once('error', () => {});
        child.stdin.end(JSON.stringify(input));
      });
    },
  };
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
export async function loadCompositionEngineModules({ modules = process.env.CINESCORE_COMPOSITION_ENGINE_MODULES, commands = process.env.CINESCORE_COMPOSITION_ENGINE_COMMANDS, cwd = process.cwd(), timeoutMs = 120_000 } = {}) {
  const paths = parseModules(modules);
  const commandConfigs = parseCommands(commands);
  for (const id of Object.keys(commandConfigs)) if (Object.hasOwn(paths, id)) throw new TypeError(`Composition engine ${id} is configured as both a module and a CLI command`);
  const engines = new Map();
  const configured = [...Object.entries(paths), ...Object.entries(commandConfigs).map(([id, config]) => [id, null, config])];
  for (const [id, modulePath, commandConfig] of configured) {
    let adapter;
    if (commandConfig) adapter = createCliAdapter(id, commandConfig, cwd);
    else {
      const absolute = isAbsolute(modulePath) ? modulePath : resolve(cwd, modulePath);
      const loaded = await import(pathToFileURL(absolute).href);
      const factory = loaded.createProvider ?? loaded.default?.createProvider;
      if (typeof factory !== 'function') throw new TypeError(`Composition engine ${id} must export createProvider()`);
      adapter = await factory({ provider: id });
    }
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
