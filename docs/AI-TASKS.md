# Supervised AI composition tasks

CineScore can run a composition request as a durable local task. Task records live in the studio SQLite database under `.runtime/`; no task service, hosted queue, sample upload, or background daemon is required. Tasks store the scene brief, a bounded status/progress record, proposal JSON, revision fence, retry count, and outcome.

## Configure a provider

The default `deterministic-cpu` provider works offline and does not require a model. For a symbolic model provider, either set up the supported Z.ai API protocol or add a local adapter module:

```sh
export CINESCORE_ZAI_API_KEY='your-local-secret'
export CINESCORE_ZAI_MODEL='your-enabled-model-id'
export CINESCORE_ZAI_PROTOCOL='openai-chat-completions'
npm start
```

`openai-chat-completions` defaults to `https://api.z.ai/api/paas/v4/chat/completions`. `anthropic-messages` defaults to `https://api.z.ai/api/anthropic/v1/messages`. The optional `CINESCORE_ZAI_ENDPOINT` overrides the full URL and must use HTTPS. Do not place the key in project files, prompt text, task requests, screenshots, or Git. The studio does not report the key in its status or task APIs. Provider output is parsed as symbolic JSON and then validated by the composition planner; it cannot call tools or edit the project.

ZCode is an agent interface with separately configured model providers; it is not treated as an undocumented local HTTP endpoint. To bridge a ZCode setup that is not using the built-in Z.ai protocol, set `CINESCORE_AI_PROVIDER_MODULE` to a local ES module exporting `createProvider()`. The module should return `{ id, generateNotes(input, { signal }) }`; it receives only scene/profile/symbolic-track data and must return an array of symbolic tracks. It never receives the studio database, session bearer, audio paths, or an apply function. Keep any provider credentials in the environment used by the local studio process.

## Review and apply

The authenticated localhost API supports:

- `GET /api/ai/provider` — safe provider readiness without credentials.
- `POST /api/ai/tasks` — enqueue `{ provider, brief, profileId, seed, sampleLimit, idempotencyKey }`.
- `GET /api/ai/tasks` and `GET /api/ai/tasks/:id` — inspect durable state and proposal.
- `POST /api/ai/tasks/:id/cancel` — cancel queued or active generation.
- `POST /api/ai/tasks/:id/retry` — manually retry a failed or interrupted generation.
- `POST /api/ai/tasks/:id/approve` — submit `{ approved: true, revision }` after inspecting the proposal.

Every proposal records the project revision used when the task was created. Approval is rejected if the revision changed, or if the supplied revision differs. The only operation which writes edits is explicit approval; it uses the existing atomic `apply_edits` path and publishes the resulting revision to connected clients. The model cannot approve its own work.

Retries are bounded to three attempts with exponential backoff. Reusing an idempotency key returns the original task (and a different request with the same key is rejected). If the server restarts during generation, CineScore automatically resumes from the saved request when a retry remains. If restart occurs during apply, CineScore will not replay the write automatically: inspect Activity first, then retry only if the edits did not commit. This prevents duplicate score edits after an ambiguous crash.

## Limits

The queue is intentionally single-process and local to the studio runtime. Provider requests are time-limited and return symbolic tracks only. There is no autonomous long-running agent loop, shell execution, external tool dispatch, or automatic audio rendering in this milestone. The deterministic planner remains available if no model is configured. Listening quality still requires a human audition; acceptance tests use generated synthetic material.
