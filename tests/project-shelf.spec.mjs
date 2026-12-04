import {test,expect} from '@playwright/test';
import {runTool} from '../scripts/control.mjs';

test('named copies reopen live and protect a newer revision', async ({page,request})=>{
 const initial=await (await request.get('/api/project')).json();
 await page.goto('/');
 await expect.poll(()=>page.evaluate(()=>window.scoreDiagnostics?.().ready)).toBe(true);
 await page.getByRole('button',{name:'Projects',exact:true}).click();
 const shelf=page.getByRole('dialog',{name:'Project Shelf',exact:true});
 await shelf.getByLabel('Name this project copy').fill('Browser copy');
 await shelf.getByRole('button',{name:'Save named copy'}).click();
 await expect(shelf.getByRole('button',{name:'Open Browser copy',exact:true})).toBeVisible();
 expect(await runTool('list_project_shelf')).toContainEqual({name:'Browser copy',revision:initial.revision});
 await runTool('apply_edits',{revision:initial.revision,label:'Change session name',operations:[{op:'set_session',name:'Changed after saving copy'}]});
 await expect(page.locator('#project')).toHaveText('Changed after saving copy');
 await expect(runTool('open_project_copy',{name:'Browser copy',revision:initial.revision,approved:true})).rejects.toThrow(/revision conflict/i);
 await expect(runTool('open_project_copy',{name:'Browser copy',revision:initial.revision+1})).rejects.toThrow(/approved/i);
 await shelf.getByRole('button',{name:'Open Browser copy',exact:true}).click();
 await page.getByRole('button',{name:'Open this copy',exact:true}).click();
 await expect(page.locator('#project')).toHaveText(initial.project.name);
 const restored=await (await request.get('/api/project')).json();
 expect(restored.revision).toBe(initial.revision+2);
 expect(restored.project).toEqual(initial.project);
});
