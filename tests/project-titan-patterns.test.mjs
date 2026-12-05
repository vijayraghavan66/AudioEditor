import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const python = process.env.TITAN_PYTHON ?? 'python3';
const script = resolve('scripts/music_engine/create_project_titan.py');

test('Project Titan generator parses and defines three distinct, bar-varying patterns', () => {
  const check = spawnSync(python, ['-m', 'py_compile', script], { encoding:'utf8' });
  assert.equal(check.status, 0, check.stderr);
  const source = spawnSync(python, ['-c', `import importlib.util,json,sys,types; sys.modules['mido']=types.SimpleNamespace(); p=${JSON.stringify(script)}; s=importlib.util.spec_from_file_location('titan',p); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); out={};\nfor d in 'ABC':\n t={r:{'id':f'titan-{d.lower()}-{r}','notes':[]} for r in ('kick','snare','hats','perc','sub','mid')}; m.add_patterns(d,t); out[d]={r:[(round(n['start']/m.STEP),n['pitch']) for n in t[r]['notes']] for r in t};\nprint(json.dumps(out))`], { encoding:'utf8' });
  assert.equal(source.status, 0, source.stderr);
  const result = JSON.parse(source.stdout);
  assert.deepEqual(Object.keys(result), ['A','B','C']);
  for (const d of ['A','B','C']) assert.ok(result[d].kick.length > 0 && result[d].sub.length > 0);
  const firstKickSteps = ['A','B','C'].map(d => result[d].kick.filter(([step]) => step < 16).map(([step]) => step));
  assert.deepEqual(firstKickSteps, [[0,10],[0,5,10],[0,8]]);
  assert.notDeepEqual(firstKickSteps[0], firstKickSteps[1]);
  assert.notDeepEqual(firstKickSteps[1], firstKickSteps[2]);
  for (const d of ['A','B','C']) {
    assert.ok(!result[d].kick.some(([step]) => step >= 96 && step < 112), `${d} bar 7 should leave a full kick break`);
    assert.ok(!result[d].snare.some(([step]) => step >= 96 && step < 112), `${d} bar 7 should leave a full snare break`);
    assert.ok(result[d].kick.some(([step]) => step >= 112), `${d} bar 8 should re-enter with the drop`);
  }
  assert.ok(result.A.sub.some(([step]) => step === 111), 'Demo A has a single late bass pickup before the drop');
  assert.ok(result.C.sub.some(([step]) => step === 111), 'Demo C has a single late bass pickup before the drop');
  assert.ok(result.B.perc.some(([step,pitch]) => step === 3 && pitch === 70), 'Demo B uses the verified metallic accent sample mapping');
});

test('Project Titan sample IDs come only from explicit local configuration', () => {
  const code = `import importlib.util,json,os,sys,types; sys.modules['mido']=types.SimpleNamespace(); p=${JSON.stringify(script)}; s=importlib.util.spec_from_file_location('titan',p); m=importlib.util.module_from_spec(s); s.loader.exec_module(m); mapping={role:'fixture-'+role for role in m.SAMPLE_ROLES}; os.environ['CINESCORE_TITAN_SAMPLE_ROLE_IDS']=json.dumps(mapping); assert m.sample_role_ids()==mapping; os.environ.pop('CINESCORE_TITAN_SAMPLE_ROLE_IDS');
try: m.sample_role_ids()
except RuntimeError as e: print(str(e))
else: raise AssertionError('missing local sample configuration was accepted')`;
  const result=spawnSync(python,['-c',code],{encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/Configure local sample IDs for roles/);
});
