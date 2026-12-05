import { expect, test } from '@playwright/test';

function midiFixture() {
  const chunk=(name,body)=>Buffer.concat([Buffer.from(name),Buffer.from([0,0,0,body.length]),Buffer.from(body)]);
  const lead=[0,255,3,4,76,101,97,100,0,0xc0,40,0,0x90,67,100,0x83,0x60,0x80,67,0,0,255,47,0];
  const drums=[0,0xc9,0,0,0x99,36,127,0x83,0x60,0x89,36,0,0,255,47,0];
  return Buffer.concat([Buffer.from([77,84,104,100,0,0,0,6,0,1,0,2,1,224]),chunk('MTrk',lead),chunk('MTrk',drums)]);
}

test('prepares imported MIDI tracks and revision-fenced sample-map operations from registered assets', async ({request}) => {
  const session=await (await request.get('/api/session')).json();
  const headers={Authorization:`Bearer ${session.token}`};
  const midi=await request.post('/api/assets',{headers:{...headers,'Content-Type':'audio/midi','X-Filename':'generated.mid'},data:midiFixture()});
  expect(midi.ok()).toBeTruthy();
  const wavBytes=Buffer.alloc(48);
  const wav=await request.post('/api/assets',{headers:{...headers,'Content-Type':'audio/wav','X-Filename':'strings-sample.wav'},data:wavBytes});
  expect(wav.ok()).toBeTruthy();
  const midiAsset=await midi.json(),sampleAsset=await wav.json();
  const project=await (await request.get('/api/project')).json();
  const response=await request.post('/api/ai/prepare-midi-import',{headers,data:{
    assetId:midiAsset.id,revision:project.revision,offset:2,
    sampleMappings:[{program:40,channel:0,assetId:sampleAsset.id,rootPitch:60}],
  }});
  expect(response.ok()).toBeTruthy();
  const result=await response.json();
  expect(result.revision).toBe(project.revision);
  expect(result.tracks.map(track=>track.instrumentFamily)).toEqual(['Strings','Percussive']);
  expect(result.operations.filter(operation=>operation.op==='add_note')).toHaveLength(2);
  expect(result.operations.find(operation=>operation.op==='add_track'&&operation.midiProgram===40).sampleMap).toEqual([{pitch:60,asset:sampleAsset.id}]);
  const stale=await request.post('/api/ai/prepare-midi-import',{headers,data:{assetId:midiAsset.id,revision:project.revision+1}});
  expect(stale.status()).toBe(409);
});

test('saves an AI-authored articulation and velocity-layered sample instrument map', async ({request}) => {
  const session=await (await request.get('/api/session')).json();
  const headers={Authorization:`Bearer ${session.token}`};
  const project=await (await request.get('/api/project')).json();
  const wav=await request.post('/api/assets',{headers:{...headers,'Content-Type':'audio/wav','X-Filename':'layered-sample.wav'},data:Buffer.alloc(48)});
  expect(wav.ok()).toBeTruthy();
  const asset=await wav.json();
  const track={id:'articulation-track',name:'Articulation test',kind:'midi',instrument:'triangle',clips:[],notes:[],gain:1,pan:0,mute:false,solo:false,color:'#b494ce'};
  const mapped={...track,instrument:'sample',sampleMap:[
    {pitch:60,lowPitch:48,highPitch:72,velocityLow:0,velocityHigh:.55,articulation:'soft',asset:asset.id},
    {pitch:60,lowPitch:48,highPitch:72,velocityLow:.55,velocityHigh:1,articulation:'soft',asset:asset.id},
    {pitch:67,lowPitch:64,highPitch:84,velocityLow:0,velocityHigh:1,articulation:'staccato',asset:asset.id},
  ],notes:[{id:'soft-note',pitch:60,start:0,duration:.5,velocity:.3,articulation:'soft'}]};
  const response=await request.put('/api/project',{headers:{...headers,'Content-Type':'application/json'},data:{revision:project.revision,label:'Test articulation maps',project:{...project.project,tracks:[...project.project.tracks,mapped]}}});
  expect(response.ok()).toBeTruthy();
  const saved=await (await request.get('/api/project')).json();
  expect(saved.project.tracks.find(item=>item.id==='articulation-track')).toMatchObject({instrument:'sample',sampleMap:mapped.sampleMap,notes:mapped.notes});
});
