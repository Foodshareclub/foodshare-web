# `api-v1-ai`

Unified AI inference Edge Function for FoodShare.

## Local Model Weights (Mac Studio over Tailscale)

`groqChat` in `lib/providers/groq.ts` supports routing OpenAI-compatible text completions to a local inference server (such as `splash` on the Mac Studio) over Tailscale, with automatic fallback to Groq if the local endpoint is unreachable, times out (`10s`), or returns a non-OK status.

### Environment / Vault Keys

- `LOCAL_AI_BASE_URL` — Base URL of the OpenAI-compatible endpoint (for example, `http://100.77.25.34:<port>/v1`).
- `LOCAL_AI_API_KEY` — Bearer token sent in `Authorization: Bearer <token>`.
- `LOCAL_AI_MODEL` — Optional model ID override (for example, `Qwen4-35B-A3B-Q8_0`). Falls back to the caller's `model` argument when unset.
- `GROQ_API_KEY` — Cloud fallback key used when `LOCAL_AI_BASE_URL` is unset or fails.
