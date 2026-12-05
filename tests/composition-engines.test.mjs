import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadCompositionEngineModules, publicCompositionEngines } from '../scripts/composition-engines.mjs';

test('loads explicitly configured symbolic engines with safe public metadata', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cinescore-engine-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modulePath = join(dir, 'engine.mjs');
  await writeFile(modulePath, `export function createProvider({provider}) { return {
    name: 'Fixture Engine', capabilities: ['compose','symbolic-notes','not safe!'],
    async generateNotes(input, {onProgress}) { onProgress({phase:'drafting'}); return [{role:'motif', notes:[{pitch:67,start:0,duration:0.5,velocity:0.8}], engine:provider, brief:input.brief}]; }
  }; }`);
  const engines = await loadCompositionEngineModules({ modules: { fixture: modulePath } });
  const engine = engines.get('fixture');
  assert.equal(engine.configured, true);
  assert.deepEqual(engine.capabilities, ['compose', 'symbolic-notes']);
  const progress = [];
  const tracks = await engine.generateNotes({ brief: { title: 'Test' } }, { onProgress: item => progress.push(item.phase) });
  assert.equal(tracks[0].engine, 'fixture');
  assert.deepEqual(progress, ['drafting']);
  assert.deepEqual(publicCompositionEngines({ modules: engines }).at(-1), {
    id: 'fixture', name: 'Fixture Engine', configured: true, capabilities: ['compose', 'symbolic-notes'],
  });
});

test('rejects invalid IDs, reserved names, malformed maps and adapters without the contract', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cinescore-engine-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modulePath = join(dir, 'invalid.mjs');
  await writeFile(modulePath, 'export const createProvider = () => ({name:"Invalid"});');
  await assert.rejects(loadCompositionEngineModules({ modules: '{broken' }), /JSON object/);
  await assert.rejects(loadCompositionEngineModules({ modules: { 'bad id': modulePath } }), /Invalid or reserved/);
  await assert.rejects(loadCompositionEngineModules({ modules: { 'zcode-ai': modulePath } }), /reserved/);
  await assert.rejects(loadCompositionEngineModules({ modules: { invalid: modulePath } }), /must implement generateNotes/);
});

test('bounds engine output size and propagates cancellation into the adapter', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cinescore-engine-bounds-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const modulePath = join(dir, 'engine.mjs');
  await writeFile(modulePath, `export function createProvider() { return {
    async generateNotes(input, {signal}) {
      if (input.mode === 'oversize') return [{notes:[{pitch:60,start:0,duration:1,velocity:1}], padding:'x'.repeat(2_100_000)}];
      return new Promise((resolve,reject) => signal.addEventListener('abort', () => reject(signal.reason), {once:true}));
    }
  }; }`);
  const engine = (await loadCompositionEngineModules({ modules: { fixture: modulePath }, timeoutMs: 50 })).get('fixture');
  await assert.rejects(engine.generateNotes({ mode: 'oversize' }), /oversized/);
  const controller = new AbortController();
  const pending = engine.generateNotes({}, { signal: controller.signal });
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(pending, /cancelled/);
});

test('runs a configured local CLI with JSON stdin and bounded symbolic JSON stdout', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cinescore-engine-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cliPath = join(dir, 'fixture.mjs');
  await writeFile(cliPath, `let text = ''; for await (const part of process.stdin) text += part;
    const input = JSON.parse(text);
    process.stdout.write(JSON.stringify([{role:'motif',notes:[{pitch:input.pitch,start:0,duration:1,velocity:0.7}]}]));`);
  const engines = await loadCompositionEngineModules({
    modules: {},
    cwd: dir,
    commands: { 'fixture-cli': { command: process.execPath, args: [cliPath], name: 'Fixture CLI', capabilities: ['compose', 'symbolic-notes'] } },
  });
  const engine = engines.get('fixture-cli');
  assert.equal(engine.name, 'Fixture CLI');
  assert.deepEqual(engine.capabilities, ['compose', 'symbolic-notes']);
  assert.deepEqual(await engine.generateNotes({ pitch: 73 }), [{
    role: 'motif', notes: [{ pitch: 73, start: 0, duration: 1, velocity: 0.7 }],
  }]);
  await assert.rejects(loadCompositionEngineModules({ modules: {}, commands: { unsafe: { command: '', args: [] } } }), /Invalid CLI command/);
});

test('aborts a running composition CLI process', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cinescore-engine-cli-abort-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cliPath = join(dir, 'slow.mjs');
  await writeFile(cliPath, `for await (const _ of process.stdin) {} await new Promise(resolve => setTimeout(resolve, 30_000));`);
  const engine = (await loadCompositionEngineModules({
    modules: {}, cwd: dir, commands: { slow: { command: process.execPath, args: [cliPath] } }, timeoutMs: 60_000,
  })).get('slow');
  const controller = new AbortController();
  const pending = engine.generateNotes({}, { signal: controller.signal });
  controller.abort(new DOMException('cancelled', 'AbortError'));
  await assert.rejects(pending, /cancelled/);
});

test('terminates a composition CLI whose stdout exceeds the response limit', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cinescore-engine-cli-output-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cliPath = join(dir, 'oversize.mjs');
  await writeFile(cliPath, `process.stdout.write('x'.repeat(2_100_000));`);
  const engine = (await loadCompositionEngineModules({
    modules: {}, cwd: dir, commands: { oversize: { command: process.execPath, args: [cliPath] } },
  })).get('oversize');
  await assert.rejects(engine.generateNotes({}), /CLI output exceeded/);
});
