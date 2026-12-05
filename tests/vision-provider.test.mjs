import test from 'node:test';
import assert from 'node:assert/strict';
import { createVisionProvider, VisionAuthorizationError, VISION_PROVIDER_LIMITS } from '../scripts/vision-provider.mjs';

const tinyImage = 'data:image/png;base64,aGVsbG8=';
const validObservation = (timestampSeconds = 1) => ({
  observations: [{ timestampSeconds, scene: 'A figure enters a dim room', actions: ['Walks into frame'], emotion: 'tense', confidence: 0.82, evidence: 'Silhouette crosses the doorway', limitations: ['Face is not clearly visible'] }],
  limitations: ['Only sampled frames were analyzed'],
});
const response = (value, status = 200) => ({ ok: status >= 200 && status < 300, status, headers: new Headers(), text: async () => JSON.stringify({ choices: [{ message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }] }) });
const local = (fetchImpl) => createVisionProvider({ provider: 'local', model: 'vision-test', fetchImpl });
const remote = (fetchImpl) => createVisionProvider({ provider: 'zai', model: 'glm-vision-test', apiKey: 'test-api-key', fetchImpl });

test('remote vision rejects frames without explicit external media authorization', async () => {
  let called = false;
  const provider = remote(async () => { called = true; return response(validObservation()); });
  await assert.rejects(provider.analyzeFrames([{ timestampSeconds: 1, dataUrl: tinyImage }]), VisionAuthorizationError);
  assert.equal(called, false);
});

test('remote requests are consented, bounded, and return normalized frame-grounded observations', async () => {
  let request;
  const provider = remote(async (url, options) => { request = { url, ...options }; return response(validObservation(1.4)); });
  const result = await provider.analyzeFrames([
    { timestampSeconds: 1, dataUrl: tinyImage },
    { timestampSeconds: 3, dataUrl: tinyImage },
  ], { authorizedExternalMedia: true, prompt: 'Score the villain entrance' });
  assert.equal(request.url.href, 'https://api.z.ai/api/paas/v4/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer test-api-key');
  const body = JSON.parse(request.body);
  assert.equal(body.messages[1].content.filter((part) => part.type === 'image_url').length, 2);
  assert.match(body.messages[1].content[0].text, /timestampSeconds=1/);
  assert.match(body.messages[1].content[0].text, /timestampSeconds=3/);
  assert.equal(result.observations[0].timestampSeconds, 1.4);
  assert.equal(result.observations[0].limitations.length, 1);
  assert.equal(result.groundedFrameCount, 2);
});

test('local loopback vision endpoint works without external media consent', async () => {
  let request;
  const provider = local(async (url, options) => { request = { url, ...options }; return response(validObservation()); });
  const result = await provider.analyzeFrames([{ timestampSeconds: 1, dataUrl: tinyImage }]);
  assert.equal(request.url.href, 'http://127.0.0.1:1234/v1/chat/completions');
  assert.equal(request.headers.Authorization, undefined);
  assert.equal(result.provider, 'local');
});

test('malformed or ungrounded observation JSON is rejected', async () => {
  const badShape = local(async () => response({ observations: [{ timestampSeconds: 1, scene: 'Door', actions: 'walks', emotion: 'tense', confidence: 0.5, evidence: 'door' }] }));
  await assert.rejects(badShape.analyzeFrames([{ timestampSeconds: 1, dataUrl: tinyImage }]), /actions must be an array/);
  const ungrounded = local(async () => response(validObservation(42)));
  await assert.rejects(ungrounded.analyzeFrames([{ timestampSeconds: 1, dataUrl: tinyImage }]), /not grounded/);
});

test('frame count, image bytes, remote endpoints, and output size are bounded', async () => {
  const provider = local(async () => response(validObservation()));
  const oneFrame = [{ timestampSeconds: 1, dataUrl: tinyImage }];
  await assert.rejects(provider.analyzeFrames(Array.from({ length: VISION_PROVIDER_LIMITS.maxFrames + 1 }, (_, i) => ({ timestampSeconds: i, dataUrl: tinyImage }))), /1 to 24/);
  const oversizedBase64Length = Math.ceil((VISION_PROVIDER_LIMITS.maxFrameBytes + 1) * 4 / 3 / 4) * 4;
  const tooLarge = `data:image/png;base64,${'A'.repeat(oversizedBase64Length)}`;
  await assert.rejects(provider.analyzeFrames([{ timestampSeconds: 1, dataUrl: tooLarge }]), /frame limit/);
  const hugeResponse = createVisionProvider({ provider: 'local', model: 'vision-test', fetchImpl: async () => ({ ok: true, status: 200, headers: new Headers(), text: async () => 'x'.repeat(VISION_PROVIDER_LIMITS.maxResponseBytes + 1) }) });
  await assert.rejects(hugeResponse.analyzeFrames(oneFrame), /response exceeds/);
  assert.throws(() => createVisionProvider({ provider: 'local', model: 'x', endpoint: 'http://192.168.1.2:8000/v1/chat/completions' }), /localhost or a loopback/);
});

test('unconfigured vision provider states that no visual analysis was performed', async () => {
  const provider = createVisionProvider({});
  assert.equal(provider.configured, false);
  await assert.rejects(provider.analyzeFrames([]), /no visual analysis was performed/);
});
