import {test,expect} from '@playwright/test';
const origin=`http://127.0.0.1:${process.env.PORT??4317}`;
test('large arrangements mount only visible 65px rows and retain a full horizontal scroll surface',async({page,request})=>{
 const {token}=await (await request.get('/api/session')).json(),state=await (await request.get('/api/project')).json();
 const tracks=Array.from({length:240},(_,i)=>({id:`virtual-${i}`,name:`Virtual track ${i+1}`,kind:'audio',color:'#79bac6',gain:1,pan:0,mute:false,solo:false,clips:[]}));
 const put=await request.put('/api/project',{headers:{Authorization:`Bearer ${token}`},data:{revision:state.revision,label:'Virtual timeline DOM fixture',project:{...state.project,name:'Virtual DOM fixture',tracks,markers:[],loop:null,video:null,duration:3600}}});expect(put.ok()).toBeTruthy();
 await page.setViewportSize({width:1100,height:760});await page.goto('/');await expect.poll(()=>page.evaluate(()=>window.scoreDiagnostics().ready)).toBe(true);
 await expect.poll(()=>page.locator('.track-row').count()).toBeLessThan(25);expect(await page.locator('#timeline').evaluate(n=>n.scrollHeight)).toBe(39+240*65);
 expect(await page.locator('.track-row').first().evaluate(n=>n.getBoundingClientRect().height)).toBe(65);
 const width=await page.locator('#timeline').evaluate(n=>n.getBoundingClientRect().width);expect(width).toBeGreaterThan(100000);
 await page.locator('#arrangement').evaluate(n=>{n.scrollTop=65*170;});await expect(page.locator('.trackhead').filter({hasText:'Virtual track 171'})).toBeVisible();
 expect(await page.locator('.track-row').count()).toBeLessThan(25);
 await page.locator('#arrangement').evaluate(n=>{n.scrollLeft=10000;});await expect.poll(()=>page.locator('#arrangement').evaluate(n=>n.scrollLeft)).toBe(10000);
});
