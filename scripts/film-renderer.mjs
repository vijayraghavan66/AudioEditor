import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const MAX_RENDER_BYTES=128*1024*1024;

/** Load an opt-in local renderer module. The module boundary keeps sample playback/rendering
 * independent from symbolic composers and makes all local paths explicit configuration. */
export async function loadFilmRenderer({modulePath=process.env.CINESCORE_FILM_RENDERER_MODULE,cwd=process.cwd(),sampleCatalogueRoot=process.env.SAMPLE_CATALOGUE_ROOT??resolve(cwd,'samples'),assetDirectory=null}={}){
  if(modulePath==null||modulePath==='')return null;
  if(typeof modulePath!=='string'||modulePath.length>2048||modulePath.includes('\0'))throw new TypeError('CINESCORE_FILM_RENDERER_MODULE must be a local module path');
  const location=resolve(cwd,modulePath);
  const loaded=await import(pathToFileURL(location).href);
  const factory=loaded.createRenderer??loaded.default?.createRenderer;
  const renderer=factory?await factory({sampleCatalogueRoot,assetDirectory}):loaded.default??loaded.renderer;
  if(!renderer||typeof renderer.render!=='function')throw new TypeError('Configured film renderer must export render(plan, context) or createRenderer()');
  return Object.freeze({
    name:String(renderer.name??'Local production renderer').slice(0,100),
    capabilities:Array.isArray(renderer.capabilities)?renderer.capabilities.slice(0,24):['sample-playback','wav-render'],
    async render(plan,context={}){
      if(context.signal?.aborted)throw context.signal.reason??new DOMException('Cancelled','AbortError');
      const output=await renderer.render(structuredClone(plan),{...context,sampleCatalogueRoot,assetDirectory});
      if(context.signal?.aborted)throw context.signal.reason??new DOMException('Cancelled','AbortError');
      const audio=output?.audio??output?.bytes;
      if(!(audio instanceof Uint8Array)||audio.byteLength<44||audio.byteLength>MAX_RENDER_BYTES||Buffer.from(audio).toString('ascii',0,4)!=='RIFF'||Buffer.from(audio).toString('ascii',8,12)!=='WAVE')throw new TypeError('Local film renderer must return bounded WAV bytes in audio or bytes');
      return {...output,audio:Buffer.from(audio),mimeType:'audio/wav',renderer:String(output.renderer??renderer.name??'Local production renderer').slice(0,100),limitations:Array.isArray(output.limitations)?output.limitations.slice(0,24):[]};
    },
  });
}

export const filmRendererLimits=Object.freeze({maxRenderBytes:MAX_RENDER_BYTES});
