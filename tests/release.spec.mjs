import {test,expect} from '@playwright/test';
import {fixture} from '../scripts/fixture.mjs';
import {execFileSync} from 'node:child_process';
const origin=`http://127.0.0.1:${process.env.PORT??4317}`;
const open=async page=>{await page.goto('/');await expect.poll(()=>page.evaluate(()=>window.scoreDiagnostics?.()?.ready)).toBe(true);};
const download=async(page,format,out)=>{await page.getByLabel('Export format').selectOption(format);const got=page.waitForEvent('download');await page.getByRole('button',{name:'Render / Download'}).click();await (await got).saveAs(out);};
const probe=path=>JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',path])).streams;
test('delivery exports a preview, isolated aligned stems and restores a portable bundle',async({page},info)=>{
 await fixture(origin,2,2);await open(page);
 await page.locator('.clip').first().click({position:{x:30,y:13}});
 await page.getByRole('button',{name:'Export…'}).click();await page.keyboard.press('Delete');await expect(page.locator('.clip')).toHaveCount(2);
 const mp3=info.outputPath('preview.mp3');await download(page,'mp3',mp3);expect(probe(mp3)[0].codec_name).toBe('mp3');
 const zip=info.outputPath('stems.zip');await download(page,'stems',zip);const listing=execFileSync('unzip',['-Z1',zip],{encoding:'utf8'}).trim().split('\n');expect(listing).toHaveLength(2);
 for(const [i,entry] of listing.entries()){const wav=info.outputPath(`stem-${i}.wav`);const data=execFileSync('unzip',['-p',zip,entry]);await (await import('node:fs/promises')).writeFile(wav,data);expect(probe(wav)[0]).toMatchObject({codec_name:'pcm_s24le',duration:'2.000000'});}
 const stem=entry=>execFileSync('unzip',['-p',zip,entry]);expect(stem(listing[0]).equals(stem(listing[1]))).toBe(false);
 const bundle=info.outputPath('portable.cinescore');await download(page,'bundle',bundle);await page.getByRole('button',{name:'Close',exact:true}).click();
 await page.getByRole('button',{name:'＋ Audio'}).click();await expect(page.locator('.track-row')).toHaveCount(3);
 page.once('dialog',d=>d.accept());await page.locator('input[accept=".cinescore"]').setInputFiles(bundle);await expect(page.locator('.track-row')).toHaveCount(2);
 await page.getByRole('button',{name:'Export…'}).click();await page.getByRole('button',{name:'Version history'}).click();await expect(page.getByText(/Create audio track/)).toBeVisible();
 await page.locator('.revision-row').filter({hasText:'Create audio track'}).getByRole('button',{name:'Restore'}).click();await expect(page.locator('.track-row')).toHaveCount(3);
 await page.screenshot({path:info.outputPath('recovery.png')});
});
test('picture thumbnails and browser MP4 export of WebM with source audio',async({page},info)=>{
 const input=info.outputPath('scoring.webm');execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x90:rate=24','-f','lavfi','-i','sine=frequency=412:sample_rate=48000','-t','2','-c:v','libvpx','-threads','2','-c:a','libopus',input]);
 await fixture(origin,2,2);await open(page);await page.locator('#files').setInputFiles(input);
 await expect(page.locator('.picture-strip canvas').first()).toBeVisible();
 await page.getByRole('button',{name:'Extract source audio'}).click();await expect(page.locator('.track-row')).toHaveCount(4);await expect(page.locator('.clip').filter({hasText:'Picture source audio.wav'})).toBeVisible();
 await page.getByRole('button',{name:'Export…'}).click();await page.getByLabel('Export format').selectOption('mp4');await page.getByLabel('Movie audio').selectOption('combined');
 const movie=info.outputPath('scored.mp4');await download(page,'mp4',movie);expect(probe(movie).map(s=>s.codec_name)).toEqual(['h264','aac']);
});

test('recorded sample instruments render and play from editable MIDI',async({page,request},info)=>{
 await fixture(origin,2,2);
 const {token}=await (await request.get('/api/session')).json();const state=await (await request.get('/api/project')).json();
 const source={id:state.project.tracks[0].clips[0].asset};
 const track={id:'sample-track',name:'Sample instrument QA',color:'#a5bf83',kind:'midi',instrument:'sample',sampleMap:[{pitch:60,asset:source.id}],clips:[],notes:[{id:'note-one',pitch:60,start:0,duration:1,velocity:.8}],gain:1,pan:0,mute:false,solo:false,fx:[{type:'width',width:1}]};
 const project={...state.project,tracks:[track],duration:2};expect((await request.put('/api/project',{data:{revision:state.revision,project,label:'QA sample instrument'},headers:{Authorization:`Bearer ${token}`}})).ok()).toBe(true);
 await open(page);await page.getByRole('button',{name:'Play',exact:true}).click();await expect.poll(()=>page.evaluate(()=>window.scoreDiagnostics().peakSeen)).toBeGreaterThan(.02);
 await page.getByRole('button',{name:'Piano roll',exact:true}).click();await expect(page.locator('.note')).toHaveCount(1);
 await page.getByRole('button',{name:'Export…'}).click();const path=info.outputPath('sample.wav');await download(page,'wav',path);expect(probe(path)[0]).toMatchObject({codec_name:'pcm_s24le',duration:'2.000000'});
 const original=await page.evaluate(async ({project,asset})=>{
  const [{Engine},{encodeWav}]=await Promise.all([import('/engine.js'),import('/formats.js')]);
  const base=structuredClone(project);
  const track=base.tracks[0];track.kind='audio';track.clips=[{asset,start:0,offset:0,duration:1,gain:.8,fadeIn:.005,fadeOut:.005}];
  return Array.from(new Uint8Array(encodeWav(await new Engine().render(0,.1,{project:base}))));
 },{project,asset:source.id});
 const actual=(await import('node:fs')).readFileSync(path);
 expect(actual.subarray(44,44+4800*6).equals(Buffer.from(original.slice(44))), 'MIDI must render the assigned sample exactly').toBe(true);
});
