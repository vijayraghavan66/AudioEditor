import { test, expect } from '@playwright/test';
import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from '../scripts/fixture.mjs';

test('restore checks original content, preserves revision, and makes the mix audible again', async ({page,request,baseURL})=>{
 await fixture(baseURL,1,2);
 const state=await (await request.get('/api/project')).json();
 const id=state.project.tracks[0].clips[0].asset;
 const response=await request.get(`/api/assets/${id}`);
 const bytes=await response.body();
 const assets=await (await request.get('/api/assets')).json();
 const name=assets.find(a=>a.id===id).name;
 const file=join(process.env.CINESCORE_QA_RUNTIME,'.runtime','assets',id);
 await rename(file,`${file}.repair-ui-backup`);
 try {
   await page.goto('/');
   const dialog=page.getByRole('dialog',{name:'Delivery and recovery'});
   await page.getByRole('button',{name:'Export…',exact:true}).click();
   await dialog.getByRole('button',{name:'Repair media'}).click();
   await expect(dialog.getByText('1 of 1 files need attention.')).toBeVisible();
   const input=dialog.getByLabel(`Restore ${name}`);
   await input.setInputFiles({name,mimeType:'audio/wav',buffer:Buffer.from('wrong file')});
   await expect(dialog.getByText('This is not the original recording. No asset was changed.')).toBeVisible();
   expect((await request.get(`/api/assets/${id}`)).status()).toBe(404);
   await input.setInputFiles({name,mimeType:'audio/wav',buffer:bytes});
   await expect(dialog.getByText('All 1 referenced files are present and the expected size.')).toBeVisible();
   await dialog.getByRole('button',{name:'Close',exact:true}).click();
   await page.getByRole('button',{name:'Play',exact:true}).click();
   await expect.poll(()=>page.evaluate(()=>window.scoreDiagnostics?.().meter.rms??0)).toBeGreaterThan(.008);
   expect((await (await request.get('/api/project')).json()).revision).toBe(state.revision);
 } finally {
   await rename(`${file}.repair-ui-backup`,file);
 }
});
