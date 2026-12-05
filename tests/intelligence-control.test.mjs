import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { runTool, tools } from '../scripts/control.mjs';

const toolNames = ['intelligence_status','index_sample_library','cancel_sample_index','search_samples','list_production_profiles',
  'list_composition_engines','import_sample_candidate','prepare_midi_import','create_composition_task','get_composition_task','cancel_composition_task','retry_composition_task','approve_composition_task',
  'plan_composition','evaluate_composition','record_sample_feedback','adjust_production_preferences','search_musical_knowledge'];

test('publishes the intelligence tools in the stdio MCP contract', () => {
  const mcp = fileURLToPath(new URL('../scripts/mcp.mjs', import.meta.url));
  const input = [
    JSON.stringify({ jsonrpc:'2.0', id:1, method:'initialize', params:{ protocolVersion:'2025-11-25' } }),
    JSON.stringify({ jsonrpc:'2.0', method:'notifications/initialized' }),
    JSON.stringify({ jsonrpc:'2.0', id:2, method:'tools/list' }),
  ].join('\n')+'\n';
  const result = spawnSync(process.execPath, [mcp], { input, encoding:'utf8', timeout:5_000 });
  assert.equal(result.status, 0, result.stderr);
  const lines = result.stdout.trim().split('\n').map(line=>JSON.parse(line));
  const listed = lines.find(line=>line.id===2)?.result?.tools?.map(tool=>tool.name) ?? [];
  for (const name of toolNames) assert.ok(listed.includes(name), `Missing MCP tool ${name}`);
});

test('validates bounded search and scene-plan inputs before making local requests', async () => {
  assert.ok(tools.some(tool=>tool.name==='plan_composition'));
  await assert.rejects(() => runTool('search_samples',{limit:101}), /Invalid arguments.limit/);
  await assert.rejects(() => runTool('plan_composition',{brief:{duration:-1}}), /Invalid arguments.brief.duration/);
  await assert.rejects(() => runTool('create_composition_task',{brief:{duration:12},provider:'Bad Engine'}), /Invalid arguments.provider/);
  const approval=tools.find(tool=>tool.name==='approve_composition_task');
  assert.equal(approval.annotations.destructiveHint,true);
  assert.match(approval.description,/Ask the user for explicit approval/);
  const edits=tools.find(tool=>tool.name==='apply_edits');
  const operations=edits.inputSchema.properties.operations.items.oneOf;
  const instrumentEdit=operations.find(operation=>operation.properties.op.const==='set_midi_instrument');
  assert.ok(instrumentEdit, 'AI can map a sample bank onto an existing MIDI track');
  assert.ok(instrumentEdit.properties.sampleMap.items.properties.velocityLow);
  assert.ok(instrumentEdit.properties.sampleMap.items.properties.articulation);
  const addNote=operations.find(operation=>operation.properties.op.const==='add_note');
  assert.ok(addNote.properties.articulation, 'AI can request note articulations');
  const transpose=operations.find(operation=>operation.properties.op.const==='transpose_notes');
  assert.ok(transpose.properties.semitones, 'AI can shift a MIDI phrase without rewriting every note');
});
