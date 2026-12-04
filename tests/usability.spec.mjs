import {test,expect} from '@playwright/test';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fixture} from '../scripts/fixture.mjs';

const origin=`http://127.0.0.1:${process.env.PORT??4317}`;
async function state(request){return (await request.get('/api/project')).json();}
async function update(request,fn){const {token}=await(await request.get('/api/session')).json();const {project,revision}=await state(request);fn(project);const res=await request.put('/api/project',{headers:{Authorization:`Bearer ${token}`}, data:{project,revision,label:'Test setup'}});expect(res.ok()).toBe(true);}
async function open(page){await page.goto('/');await expect.poll(()=>page.evaluate(()=>window.scoreDiagnostics?.().ready)).toBe(true);}

test('Quick Start and optional audible starter are discoverable without replacing an active project',async({page,request},info)=>{
 await update(request,p=>Object.assign(p,{tracks:[],markers:[],video:null,loop:null,name:'Untitled Project',duration:0}));
 await open(page);await page.getByRole('button',{name:'Quick Start'}).click();const help=page.getByRole('dialog');await expect(help).toBeVisible();await expect(help.getByText(/codex mcp add cinescore/)).toBeVisible();await page.keyboard.press('Escape');await expect(help).toBeHidden();
 await page.getByRole('button',{name:'Load synthetic starter'}).click();await expect(page.locator('.midi-clip')).toHaveCount(3);await expect(page.locator('#project')).toHaveText('First Cue · Synthetic Starter');
 await page.getByRole('button',{name:'Play',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.scoreDiagnostics().peakSeen)).toBeGreaterThan(.01);
 await page.getByTitle('Stop',{exact:true}).click();await page.screenshot({path:info.outputPath('starter.png')});await page.reload();await expect(page.locator('.midi-clip')).toHaveCount(3);await expect(page.getByRole('button',{name:'Load synthetic starter'})).toHaveCount(0);
});

test('overlapping clips crossfade, preserve group motion, copy and undo',async({page,request},info)=>{
 await fixture(origin,1,4);await update(request,p=>{const [c]=p.tracks[0].clips;c.duration=2;p.tracks[0].clips.push({...c,id:'overlap',name:'Overlap',start:1.5});});
 await open(page);await page.locator('.clip').nth(0).click({position:{x:25,y:24}});await expect(page.locator('.clip.selected')).toHaveCount(1);await page.locator('.clip').nth(1).click({position:{x:31,y:24},modifiers:['Shift']});
 await expect(page.locator('.clip.selected')).toHaveCount(2);await page.getByRole('button',{name:'Crossfade',exact:true}).click();
 const faded=await state(request);expect(faded.project.tracks[0].clips.map(c=>[c.fadeIn,c.fadeOut])).toEqual([[0,.5],[.5,0]]);await expect(page.locator('#status')).toHaveText(`Saved · r${faded.revision}`);
 const pos=await page.locator('.clip').first().boundingBox();await page.mouse.move(pos.x+24,pos.y+20);await page.mouse.down();await page.mouse.move(pos.x+60,pos.y+20,{steps:4});await page.mouse.up();
 await expect.poll(async()=>(await state(request)).project.tracks[0].clips.map(c=>c.start)).toEqual([1,2.5]);
 await expect(page.locator('#status')).toHaveText(`Saved · r${faded.revision+1}`);
 await page.getByLabel('Ruler display').selectOption('frames');await expect(page.locator('.tick').first()).toContainText('00:00:00:00');
 await page.locator('.clip.selected').first().focus();await page.keyboard.press('Control+c');await page.keyboard.press('Control+v');await expect(page.locator('.clip')).toHaveCount(4);
 await page.locator('#undo').click();await expect(page.locator('.clip')).toHaveCount(2);await page.screenshot({path:info.outputPath('crossfade.png')});
});

test('stdio model control is discoverable, atomic, guarded, and reflected live in the browser',async({page,request})=>{
 await fixture(origin,1,3);await open(page);
 const child=spawn(process.execPath,['scripts/mcp.mjs'],{stdio:['pipe','pipe','pipe']});const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();let id=0;
 const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
 const call=async(method,params)=>{const key=++id;send({jsonrpc:'2.0',id:key,method,params});const packet=JSON.parse((await lines.next()).value);expect(packet.id).toBe(key);return packet;};
 const invoke=async(name,args)=> (await call('tools/call',{name,arguments:args})).result;
 try{
  child.stdin.write('invalid json\n');expect(JSON.parse((await lines.next()).value).error.code).toBe(-32700);
  expect((await call('tools/list')).error.code).toBe(-32002);expect((await call('initialize',{protocolVersion:'2025-06-18'})).result.protocolVersion).toBe('2025-06-18');send({jsonrpc:'2.0',method:'notifications/initialized'});
  expect((await call('tools/list')).result.tools.map(t=>t.name)).toEqual(['get_project','list_project_shelf','save_project_copy','open_project_copy','list_assets','export_project','apply_edits']);const {revision}=JSON.parse((await invoke('get_project',{})).content[0].text);
  expect((await invoke('apply_edits',{revision,label:'Atomic failure',operations:[{op:'add_track',id:'m',name:'Model motif',kind:'midi'},{op:'add_note',track:'unknown',pitch:62,start:0,duration:1,velocity:.8}]})).isError).toBe(true);expect((await state(request)).revision).toBe(revision);
  const batch={revision,label:'Model added cue and motif',operations:[{op:'add_track',id:'m',name:'Model motif',kind:'midi'},{op:'add_note',track:'m',id:'n',pitch:62,start:0,duration:1,velocity:.8},{op:'mix_track',track:'qa-0',gain:.2,pan:-.1},{op:'add_cue',name:'Model hit',time:1.5}]};
  const saved=JSON.parse((await invoke('apply_edits',batch)).content[0].text);expect(saved).toMatchObject({revision:revision+1,applied:4,activity:{actor:'model'}});
  await expect(page.getByText(/Model motif/).first()).toBeVisible();await expect(page.getByText('Model hit')).toBeVisible();await page.getByRole('button',{name:'Activity',exact:true}).click();await expect(page.getByText(/Model added cue and motif/)).toBeVisible();
  expect((await invoke('apply_edits',batch)).content[0].text).toMatch(/Revision conflict/);expect((await invoke('apply_edits',{revision:saved.revision,label:'Forbidden removal',operations:[{op:'remove_note',track:'m',id:'n'}]})).content[0].text).toMatch(/allowRemoval/);expect((await state(request)).revision).toBe(saved.revision);
 }finally{child.stdin.end();child.kill();}
});
