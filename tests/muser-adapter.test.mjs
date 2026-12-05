import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { toneWav } from '../scripts/fixture.mjs';
import { writeMidi } from '../public/formats.js';
import { createMuserAdapter, validateMuserProject } from '../scripts/muser-adapter.mjs';

function muserProject() {
  return {
    schema_version:1, name:'Synthetic Muser cue', tempo:120, time_signature:{numerator:4,denominator:4},
    sections:[{name:'Intro',bars:4},{name:'Lift',bars:4}], form:['Intro','Lift'], automation:[{target:'master_gain_db',shape:'points',points:[[0,-3],[8,0]]}],
    tracks:[{name:'Bass',instrument:'bass.synth',automation:[{target:'gain_db',shape:'points',points:[[0,-5],[8,-1]]}],clips:[{start:0,length:8,notes:[{pitch:36,start:0,length:1,velocity:.9}]}]}],
  };
}

async function fixture(t) {
  const root=await mkdtemp(join(tmpdir(),'cinescore-muser-fixture-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const projectPath=join(root,'synthetic.muser.json');
  await writeFile(projectPath,JSON.stringify(muserProject()));
  const midi=Buffer.from(writeMidi([{pitch:36,start:0,duration:.5,velocity:.9},{pitch:43,start:.5,duration:.25,velocity:.7}],120));
  const wav=toneWav(80,.1);
  const cliPath=join(root,'fake-muser.mjs');
  const midi64=midi.toString('base64'),wav64=wav.toString('base64');
  await writeFile(cliPath,`import {mkdir,writeFile} from 'node:fs/promises';import {dirname} from 'node:path';
    const a=process.argv.slice(2);
    if(a[0]==='instruments'&&a.includes('--json')){console.log(JSON.stringify([{name:'drums.808',family:'drums'}]));process.exit(0);}
    if(a[0]==='sounds'&&a[1]==='list'&&a.includes('--json')){console.log(JSON.stringify([{name:'Reference Kit',path:'/private/samples/kit.sfz',kind:'sfz'}]));process.exit(0);}
    if(a[0]==='effects'&&a.includes('--json')){console.log(JSON.stringify([{name:'compressor'}]));process.exit(0);}
    if(a[0]==='validate'){console.log('OK: synthetic project');process.exit(0);}
    if(a[0]==='midi'){const out=a[a.indexOf('-o')+1];await writeFile(out,Buffer.from('${midi64}','base64'));process.exit(0);}
    if(a[0]==='export-data'){const out=a[a.indexOf('-o')+1];await writeFile(out,JSON.stringify({sections:[{name:'Intro'}],notes:[{pitch:36}],path:'/private/samples/private.wav'}));process.exit(0);}
    if(a[0]==='render'){const out=a[a.indexOf('-o')+1];await writeFile(out,Buffer.from('${wav64}','base64'));process.exit(0);}
    if(a[0]==='analyze'){console.log('Bass is clear in the opening.');process.exit(0);}
    if(a[0]==='export-daw'){const out=a[a.indexOf('-o')+1];await mkdir(out,{recursive:true});await writeFile(dirname(out)+'/unused','');await writeFile(out+'/IMPORT.md','Synthetic MIDI handoff');process.exit(0);}
    console.error('unknown fake command');process.exit(2);`);
  return {root,projectPath,adapter:createMuserAdapter({command:process.execPath,args:[cliPath],cwd:root})};
}

test('validates bounded Muser structure while preserving editable note, arrangement, and automation data', () => {
  const project=muserProject();
  assert.deepEqual(validateMuserProject(project),{trackCount:1,clipCount:1,explicitNoteCount:1,automationLaneCount:2});
  assert.throws(()=>validateMuserProject({...project,tempo:0}),/tempo/);
  assert.throws(()=>validateMuserProject({...project,tracks:[{instrument:'bass',clips:[{start:0,length:4,notes:[{pitch:128,start:0,length:1}]}]}]}),/note 1 is invalid/);
});

test('discovers local sounds/instruments/effects without returning catalogue file paths',async t=>{
  const {adapter}=await fixture(t);
  const capabilities=await adapter.discover();
  assert.deepEqual(capabilities.supportedOperations,['validate','midi','render','analyze','export-data','export-daw']);
  assert.equal(capabilities.catalogs.instruments[0].name,'drums.808');
  assert.equal(capabilities.catalogs.sounds[0].name,'Reference Kit');
  assert.equal(JSON.stringify(capabilities).includes('/private/samples'),false);
});

test('imports validated Muser projects as editable MIDI with section and automation metadata',async t=>{
  const {adapter,projectPath}=await fixture(t);
  const imported=await adapter.importProject(projectPath);
  assert.equal(imported.sourceEngine,'muser');
  assert.equal(imported.brief.title,'Synthetic Muser cue');
  assert.equal(imported.tracks[0].notes.length,2);
  assert.equal(imported.tracks[0].notes[0].pitch,36);
  assert.deepEqual(imported.arrangement.form,['Intro','Lift']);
  assert.equal(imported.automation.length,2);
  assert.equal(imported.visualData.path,undefined,'exported local source paths are omitted');
  assert.ok(Buffer.isBuffer(imported.midi));
  assert.equal((await adapter.validate(projectPath)).valid,true);
});

test('renders actual WAV bytes, provides analysis, and exports a DAW handoff',async t=>{
  const {adapter,projectPath,root}=await fixture(t);
  const rendered=await adapter.render(projectPath);
  assert.equal(rendered.mimeType,'audio/wav');
  assert.equal(rendered.audio.subarray(0,4).toString(),'RIFF');
  assert.equal(rendered.durationBeats,8);
  assert.match((await adapter.analyze(projectPath)).report,/Bass is clear/);
  const exported=await adapter.exportDaw(projectPath,'exports/synthetic');
  assert.deepEqual(exported.files,['IMPORT.md']);
  assert.equal((await readFile(join(root,'exports/synthetic/IMPORT.md'),'utf8')),'Synthetic MIDI handoff');
});

test('rejects project files outside the configured local root',async t=>{
  const {adapter,root}=await fixture(t);
  const outside=await mkdtemp(join(tmpdir(),'outside-muser-'));
  t.after(()=>rm(outside,{recursive:true,force:true}));
  const path=join(outside,'not-allowed.muser.json');
  await writeFile(path,JSON.stringify(muserProject()));
  await assert.rejects(adapter.validate(path),/inside the configured MUSER_PROJECT_ROOT/);
  await assert.rejects(adapter.exportDaw(join(root,'synthetic.muser.json'),'../outside'),/inside MUSER_PROJECT_ROOT/);
});
