import { pathToFileURL } from 'node:url';
import { isAbsolute, resolve } from 'node:path';

/**
 * Load the optional zcode-ai adapter without tying the studio to a hosted SDK.
 * The adapter receives composition context only; it never receives the studio
 * write token, database handle, asset paths, or an apply callback.
 */
function decodeSymbolicTracks(text) {
  const source = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let value;
  try { value = JSON.parse(source); }
  catch {
    const start=source.indexOf('{'), end=source.lastIndexOf('}');
    if (start<0 || end<=start) throw new TypeError('Provider did not return structured JSON');
    value=JSON.parse(source.slice(start,end+1));
  }
  if (!value || !Array.isArray(value.tracks) || value.tracks.length>16) throw new TypeError('Provider output must contain at most 16 symbolic tracks');
  return value.tracks;
}

function configuredZai({ protocol, apiKey, model, baseUrl, fetchImpl, timeoutMs }) {
  const mode=protocol ?? 'openai-chat-completions';
  if (!['openai-chat-completions','anthropic-messages'].includes(mode)) throw new TypeError('CINESCORE_ZAI_PROTOCOL must be openai-chat-completions or anthropic-messages');
  if (typeof apiKey!=='string' || apiKey.length<8 || apiKey.length>512) throw new TypeError('CINESCORE_ZAI_API_KEY is required for the configured Z.ai protocol');
  if (typeof model!=='string' || !model.trim() || model.length>120) throw new TypeError('CINESCORE_ZAI_MODEL is required');
  const endpoint=baseUrl ?? (mode==='openai-chat-completions'
    ? 'https://api.z.ai/api/paas/v4/chat/completions'
    : 'https://api.z.ai/api/anthropic/v1/messages');
  const url=new URL(endpoint);
  if (url.protocol!=='https:') throw new TypeError('Provider endpoint must use HTTPS');
  if (typeof fetchImpl!=='function') throw new TypeError('No fetch implementation is available for the provider');
  return {
    id:`zai-${mode}`,
    async generateNotes(input,{signal}={}) {
      const controller=new AbortController();
      const abort=()=>controller.abort(signal?.reason ?? new DOMException('Aborted','AbortError'));
      signal?.addEventListener('abort',abort,{once:true});
      const timer=setTimeout(()=>controller.abort(new Error('Provider request timed out')),timeoutMs); timer.unref?.();
      const system='You are a supervised symbolic composition assistant. Return only JSON with this shape: {"tracks":[{"role":"motif","name":"Motif","instrument":"triangle","notes":[{"pitch":60,"start":0,"duration":0.5,"velocity":0.7}]}]}. Keep notes inside the supplied scene duration. Do not include audio, markdown, tools, or prose.';
      const user=JSON.stringify({brief:input.brief,profile:input.profile,seed:input.seed,existingTracks:input.tracks});
      let request;
      if (mode==='openai-chat-completions') {
        request={method:'POST',headers:{Authorization:`Bearer ${apiKey}`,'Content-Type':'application/json'},body:JSON.stringify({model,temperature:0.2,response_format:{type:'json_object'},messages:[{role:'system',content:system},{role:'user',content:user}]})};
      } else {
        request={method:'POST',headers:{'x-api-key':apiKey,'anthropic-version':'2023-06-01','Content-Type':'application/json'},body:JSON.stringify({model,max_tokens:4096,system,messages:[{role:'user',content:user}]})};
      }
      try {
        const response=await fetchImpl(url,{...request,signal:controller.signal,redirect:'error'});
        const declaredLength=Number(response.headers?.get?.('content-length'));
        if (Number.isFinite(declaredLength) && declaredLength>1_048_576) throw new RangeError('Provider response exceeds 1 MiB');
        const body=await response.text();
        if (body.length>1_048_576) throw new RangeError('Provider response exceeds 1 MiB');
        if (!response.ok) throw new Error(`Provider returned HTTP ${response.status}`);
        let data;
        try {data=JSON.parse(body);} catch {throw new TypeError('Provider returned invalid JSON');}
        const text=mode==='openai-chat-completions'?data.choices?.[0]?.message?.content:data.content?.find(item=>item.type==='text')?.text;
        return decodeSymbolicTracks(text);
      } finally {clearTimeout(timer);signal?.removeEventListener('abort',abort);}
    },
  };
}

export async function loadCompositionProvider({ modulePath = process.env.CINESCORE_AI_PROVIDER_MODULE,
  protocol=process.env.CINESCORE_ZAI_PROTOCOL, apiKey=process.env.CINESCORE_ZAI_API_KEY,
  model=process.env.CINESCORE_ZAI_MODEL, baseUrl=process.env.CINESCORE_ZAI_ENDPOINT,
  timeoutMs = 90_000, fetchImpl=globalThis.fetch } = {}) {
  if (!modulePath && !apiKey) return { id:'deterministic-cpu', configured:false, generateNotes:async()=>null };
  if (!modulePath) return { ...configuredZai({protocol,apiKey,model,baseUrl,fetchImpl,timeoutMs}), configured:true };
  if (typeof modulePath !== 'string' || modulePath.length > 2048 || modulePath.includes('\0')) {
    throw new TypeError('CINESCORE_AI_PROVIDER_MODULE must be a local module path');
  }
  const resolved = resolve(modulePath);
  if (!isAbsolute(resolved)) throw new TypeError('Provider module path must resolve locally');
  const loaded = await import(pathToFileURL(resolved).href);
  const factory = loaded.createProvider ?? loaded.default?.createProvider;
  if (typeof factory !== 'function') throw new TypeError('Provider module must export createProvider()');
  const adapter = await factory({ provider: 'zcode-ai' });
  if (!adapter || typeof adapter.generateNotes !== 'function') {
    throw new TypeError('Provider adapter must implement generateNotes(input, { signal })');
  }
  const id = typeof adapter.id === 'string' && adapter.id.trim() ? adapter.id.slice(0, 120) : 'zcode-ai';
  return {
    id, configured: true,
    async generateNotes(input, { signal } = {}) {
      if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
      const controller = new AbortController();
      const abort = () => controller.abort(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', abort, { once: true });
      const timer = setTimeout(() => controller.abort(new Error('Provider request timed out')), timeoutMs);
      timer.unref?.();
      try {
        const result = await adapter.generateNotes(structuredClone(input), { signal: controller.signal });
        if (result !== null && result !== undefined && !Array.isArray(result)) {
          throw new TypeError('Provider output must be an array of symbolic tracks');
        }
        return result ?? null;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    },
  };
}
