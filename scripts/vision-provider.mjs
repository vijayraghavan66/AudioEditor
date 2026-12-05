const MAX_FRAMES = 24;
const MAX_FRAME_BYTES = 1_500_000;
const MAX_TOTAL_FRAME_BYTES = 12_000_000;
const MAX_RESPONSE_BYTES = 512_000;
const MAX_OBSERVATIONS = 48;
const MAX_TEXT = 800;

export class VisionAuthorizationError extends Error {
  constructor() {
    super('External media authorization is required before sending frames to a remote vision provider');
    this.name = 'VisionAuthorizationError';
  }
}

function localEndpoint(url) {
  if (!['http:', 'https:'].includes(url.protocol)) return false;
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host === '::1' || host === '[::1]' || host === '127.0.0.1' || host.endsWith('.localhost');
}

function parseFrames(frames) {
  if (!Array.isArray(frames) || frames.length < 1 || frames.length > MAX_FRAMES) {
    throw new RangeError(`frames must contain 1 to ${MAX_FRAMES} extracted images`);
  }
  let total = 0;
  const parsed = frames.map((frame, index) => {
    const timestampSeconds = Number(frame?.timestampSeconds);
    const dataUrl = frame?.dataUrl;
    if (!Number.isFinite(timestampSeconds) || timestampSeconds < 0 || timestampSeconds > 86_400) {
      throw new TypeError(`frames[${index}].timestampSeconds must be between 0 and 86400`);
    }
    if (typeof dataUrl !== 'string') throw new TypeError(`frames[${index}].dataUrl must be a base64 image data URL`);
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
    if (!match || match[2].length % 4 !== 0) throw new TypeError(`frames[${index}].dataUrl must be a JPEG, PNG or WebP base64 data URL`);
    const bytes = Math.floor(match[2].length * 3 / 4) - (match[2].endsWith('==') ? 2 : match[2].endsWith('=') ? 1 : 0);
    if (bytes <= 0 || bytes > MAX_FRAME_BYTES) throw new RangeError(`frames[${index}] exceeds the ${MAX_FRAME_BYTES} byte frame limit`);
    total += bytes;
    if (total > MAX_TOTAL_FRAME_BYTES) throw new RangeError(`Extracted frames exceed the ${MAX_TOTAL_FRAME_BYTES} byte request limit`);
    return { timestampSeconds, dataUrl };
  });
  parsed.sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i].timestampSeconds === parsed[i - 1].timestampSeconds) throw new TypeError('Frame timestamps must be unique');
  }
  return parsed;
}

function boundedText(value, field, { required = true, max = MAX_TEXT } = {}) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max) {
    throw new TypeError(`${field} must be ${required ? 'a non-empty' : 'a'} string of at most ${max} characters`);
  }
  return value.trim();
}

function normalizeObservations(raw, frames) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.observations)) {
    throw new TypeError('Vision output must be a JSON object with an observations array');
  }
  if (raw.observations.length > MAX_OBSERVATIONS) throw new RangeError(`Vision output exceeds ${MAX_OBSERVATIONS} observations`);
  const frameTimes = frames.map(({ timestampSeconds }) => timestampSeconds);
  const observations = raw.observations.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new TypeError(`observations[${index}] must be an object`);
    const timestampSeconds = Number(item.timestampSeconds);
    if (!Number.isFinite(timestampSeconds) || timestampSeconds < 0 || timestampSeconds > 86_400) throw new TypeError(`observations[${index}].timestampSeconds is invalid`);
    const nearest = Math.min(...frameTimes.map((time) => Math.abs(time - timestampSeconds)));
    if (nearest > 1.5) throw new TypeError(`observations[${index}] timestamp is not grounded in an extracted frame`);
    const confidence = Number(item.confidence);
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new TypeError(`observations[${index}].confidence must be between 0 and 1`);
    const actions = item.actions;
    if (!Array.isArray(actions) || actions.length > 8) throw new TypeError(`observations[${index}].actions must be an array of at most 8 strings`);
    return {
      timestampSeconds,
      scene: boundedText(item.scene, `observations[${index}].scene`),
      actions: actions.map((action, actionIndex) => boundedText(action, `observations[${index}].actions[${actionIndex}]`, { max: 240 })),
      emotion: boundedText(item.emotion, `observations[${index}].emotion`),
      confidence,
      evidence: boundedText(item.evidence, `observations[${index}].evidence`),
      limitations: Array.isArray(item.limitations) ? item.limitations.slice(0, 8).map((value, limitationIndex) => boundedText(value, `observations[${index}].limitations[${limitationIndex}]`, { max: 300 })) : [],
    };
  }).sort((a, b) => a.timestampSeconds - b.timestampSeconds);
  const limitations = Array.isArray(raw.limitations) ? raw.limitations.slice(0, 12).map((value, index) => boundedText(value, `limitations[${index}]`, { max: 300 })) : [];
  return { observations, limitations };
}

function responseContent(payload) {
  const content = payload?.choices?.[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((part) => part?.type === 'text').map((part) => part.text ?? '').join('\n');
  throw new TypeError('Vision provider response did not contain message text');
}

/**
 * Create a bounded, OpenAI-compatible frame-analysis client.
 * `provider` must be `zai` or `local`. Remote media transmission is opt-in per call.
 */
export function createVisionProvider({
  provider = process.env.CINESCORE_VISION_PROVIDER,
  endpoint = process.env.CINESCORE_VISION_ENDPOINT,
  model = process.env.CINESCORE_VISION_MODEL,
  apiKey = process.env.CINESCORE_VISION_API_KEY,
  timeoutMs = 60_000,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!provider) return { id: 'unconfigured-vision', configured: false, remote: false, analyzeFrames: async () => { throw new Error('Vision provider is not configured; no visual analysis was performed'); } };
  if (!['zai', 'local'].includes(provider)) throw new TypeError('CINESCORE_VISION_PROVIDER must be zai or local');
  const remote = provider === 'zai';
  const url = new URL(endpoint ?? (remote ? 'https://api.z.ai/api/paas/v4/chat/completions' : 'http://127.0.0.1:1234/v1/chat/completions'));
  if (remote && url.protocol !== 'https:') throw new TypeError('Remote vision endpoints must use HTTPS');
  if (!remote && !localEndpoint(url)) throw new TypeError('Local vision endpoints must use localhost or a loopback IP address');
  if (typeof model !== 'string' || !model.trim() || model.length > 120) throw new TypeError('CINESCORE_VISION_MODEL is required (configure a vision-capable model)');
  if (remote && (typeof apiKey !== 'string' || apiKey.length < 8 || apiKey.length > 512)) throw new TypeError('CINESCORE_VISION_API_KEY is required for Z.ai');
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1_000 || timeoutMs > 180_000) throw new RangeError('Vision timeout must be between 1000 and 180000 ms');
  if (typeof fetchImpl !== 'function') throw new TypeError('No fetch implementation is available for the vision provider');

  return {
    id: provider === 'zai' ? `zai-vision:${model}` : `local-vision:${model}`,
    configured: true,
    remote,
    async analyzeFrames(inputFrames, { authorizedExternalMedia = false, prompt = 'Describe visible scene, action and emotion for film music scoring.', signal } = {}) {
      if (remote && authorizedExternalMedia !== true) throw new VisionAuthorizationError();
      const frames = parseFrames(inputFrames);
      const boundedPrompt = boundedText(prompt, 'prompt', { max: 2_000 });
      const frameText = frames.map((frame, index) => `Frame ${index + 1}: timestampSeconds=${frame.timestampSeconds}`).join('\n');
      const instructions = 'Analyze only visible evidence in the supplied frames. Do not infer unseen events, dialogue, character identity, or off-screen action. Return only JSON: {"observations":[{"timestampSeconds":0,"scene":"...","actions":["..."],"emotion":"...","confidence":0.0,"evidence":"visible evidence","limitations":["..."]}],"limitations":["..."]}. Use timestamps close to the supplied frame timestamps. Use low confidence or state uncertainty when evidence is ambiguous.';
      const controller = new AbortController();
      const abort = () => controller.abort(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      const timer = setTimeout(() => controller.abort(new Error('Vision provider request timed out')), timeoutMs);
      timer.unref?.();
      try {
        const content = [{ type: 'text', text: `${boundedPrompt}\n\nExtracted frame timestamps:\n${frameText}` }, ...frames.map((frame) => ({ type: 'image_url', image_url: { url: frame.dataUrl } }))];
        const headers = { 'Content-Type': 'application/json' };
        if (remote) headers.Authorization = `Bearer ${apiKey}`;
        const response = await fetchImpl(url, {
          method: 'POST', headers, redirect: 'error', signal: controller.signal,
          body: JSON.stringify({ model, temperature: 0, max_tokens: 4_096, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: instructions }, { role: 'user', content }] }),
        });
        const declaredLength = Number(response.headers?.get?.('content-length'));
        if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) throw new RangeError(`Vision response exceeds ${MAX_RESPONSE_BYTES} bytes`);
        const text = await response.text();
        if (text.length > MAX_RESPONSE_BYTES) throw new RangeError(`Vision response exceeds ${MAX_RESPONSE_BYTES} bytes`);
        if (!response.ok) throw new Error(`Vision provider returned HTTP ${response.status}`);
        let payload;
        try { payload = JSON.parse(text); } catch { throw new TypeError('Vision provider returned invalid transport JSON'); }
        let result;
        try { result = JSON.parse(responseContent(payload)); } catch { throw new TypeError('Vision provider returned invalid observation JSON'); }
        return { ...normalizeObservations(result, frames), provider: provider, model, groundedFrameCount: frames.length };
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
      }
    },
  };
}

export const VISION_PROVIDER_LIMITS = Object.freeze({ maxFrames: MAX_FRAMES, maxFrameBytes: MAX_FRAME_BYTES, maxTotalFrameBytes: MAX_TOTAL_FRAME_BYTES, maxResponseBytes: MAX_RESPONSE_BYTES, maxObservations: MAX_OBSERVATIONS });
