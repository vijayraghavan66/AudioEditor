# Configurable film vision provider

CineScore's music director currently has a text-only composition adapter. That adapter does not analyze video. The optional vision client in `scripts/vision-provider.mjs` accepts **already extracted** timestamped image data URLs and sends them to an OpenAI-compatible chat-completions endpoint. It does not inspect a movie file, extract frames, create a cue sheet, or claim to understand a scene when no vision provider is configured.

## Configuration

Set a provider and a vision-capable model explicitly:

```sh
# Z.ai (remote; external-media authorization is still required per request)
export CINESCORE_VISION_PROVIDER=zai
export CINESCORE_VISION_ENDPOINT=https://api.z.ai/api/paas/v4/chat/completions
export CINESCORE_VISION_MODEL=glm-5.3-flash
export CINESCORE_VISION_API_KEY='...'

# Or a compatible local server bound to loopback; no external transfer occurs.
export CINESCORE_VISION_PROVIDER=local
export CINESCORE_VISION_ENDPOINT=http://127.0.0.1:1234/v1/chat/completions
export CINESCORE_VISION_MODEL='<your-local-vision-model-id>'
```

Create the client with `createVisionProvider()` and call:

```js
const result = await vision.analyzeFrames(frames, {
  prompt: 'Describe visible events for a cinematic score.',
  authorizedExternalMedia: userGrantedExternalTransfer,
  signal: taskAbortSignal,
});
```

Each frame is `{ timestampSeconds, dataUrl }`, where `dataUrl` is a base64 JPEG, PNG, or WebP. **Do not set `authorizedExternalMedia: true` without explicit user authorization for this media transfer.** The Z.ai client refuses the request before making a network call if consent is absent. The `local` provider only accepts `localhost` or a loopback IP, and never sends an API key. Keep video upload, frame extraction, and consent UI in the application layer; this client is not a substitute for those controls.

The normalized result has `observations` with timestamp, scene description, visible actions, emotion, confidence, evidence, and limitations. It also includes request-level limitations and provider/model identity. Timestamps must be within 1.5 seconds of a submitted frame. Treat model descriptions as uncertain observations, not ground truth; keep the submitted frame times available when users inspect or correct cue sheets.

If configuration is absent, `configured` is false and `analyzeFrames` fails with an explicit “no visual analysis was performed” error. HTTP errors, timeout, invalid JSON, invalid schema, and ungrounded timestamps fail closed; callers should surface the task failure instead of substituting invented observations.

## Bounds

- Up to 24 timestamped frames per request.
- Up to 1.5 MB per encoded frame and 12 MB total frame data.
- Provider response capped at 512 KB; structured observation list capped at 48 entries.
- Request timeout defaults to 60 seconds and is configurable from 1 to 180 seconds.
- Remote endpoints require HTTPS. Local mode is restricted to loopback hostnames/addresses.

The client does not resize or sample video frames. The upstream extractor should resize/compress representative frames and select moments efficiently before calling it.

## Local model candidates (not tested here)

For Apple Silicon with 16 GB unified memory, candidates to evaluate locally include `mlx-community/Qwen3.5-4B-MLX-4bit` and `mlx-community/Qwen3-VL-4B-Instruct-4bit`. These are candidates only: this repository has not downloaded them or verified inference, quality, memory use, or M5 compatibility. The vLLM-MLX project describes multimodal support as experimental; validate the specific model/runtime combination on the target Mac before relying on it. No model assets are downloaded by CineScore.

References:

- [Z.AI Chat Completions API](https://docs.z.ai/api-reference)
- [GLM-5.3-Flash model guide](https://docs.z.ai/guides/video-understanding)
- [Qwen3.5 4B MLX 4-bit candidate](https://huggingface.co/mlx-community/Qwen3.5-4B-MLX-4bit)
- [Qwen3-VL 4B MLX 4-bit candidate](https://huggingface.co/mlx-community/Qwen3-VL-4B-Instruct-4bit)
- [vLLM-MLX project](https://github.com/waybarrios/vllm-mlx)

## Focused verification

```sh
node --test tests/vision-provider.test.mjs
```

Tests use a mock fetch and tiny synthetic image payloads. They verify consent enforcement, bounded multimodal payloads, schema/grounding validation, and local loopback mode. They do not contact a provider or evaluate real video understanding.
