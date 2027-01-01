# `api-v1-ai`

Unified AI inference Edge Function for FoodShare.

## Local Model Weights (Mac Studio over Tailscale)

`groqChat` in `lib/providers/groq.ts` supports routing OpenAI-compatible text completions to a local inference server (such as `splash` on the Mac Studio) over Tailscale, with automatic fallback to Groq if the local endpoint is unreachable, times out (`10s`), or returns a non-OK status.

### Environment / Vault Keys

- `LOCAL_AI_BASE_URL` — Base URL of the OpenAI-compatible endpoint (for example, `http://100.77.25.34:<port>/v1`).
- `LOCAL_AI_API_KEY` — Bearer token sent in `Authorization: Bearer <token>`.
- `LOCAL_AI_MODEL` — Optional model ID override (for example, `Qwen4-35B-A3B-Q8_0`). Falls back to the caller's `model` argument when unset.
- `GROQ_API_KEY` — Cloud fallback key used when `LOCAL_AI_BASE_URL` is unset or fails.

## Cover Enrichment Queue: Failure Composition

`listing_enrich_queue` `failed` rows are dominated by the a2 (SERP) consent
gate, not by budget or code defects. Measured 2026-12-31 (queue: 3,335
failed / 1,531 done): ~83% of failures are the `no website + a2 gated`
family. The deferral fix (PR #324) stops the retry storm, but clearing
these rows needs operator consent to open `ALLOW_SERP_FALLBACK` (paid
SERP) or acceptance that the title-card floor covers display. Only the
a1-exhausted / verification-failure remainder (~17%) is code-addressable.

### Stage 7 budget declines carry no `; cover:` suffix

Stage 7 (`createListingCover`) is budget-gated via `consume_ai_budget(
"cover_generate")` (`api-v1-products/lib/listing-cover.ts`). When the
consume declines, the gate throws `CoverBudgetExhausted`, which the
enrich stage-7 catch converts to `AiBudgetExceededError` and rethrows —
so the row fails with only the a1/a2 reason, indistinguishable from a
pure gate failure in `last_error`. PR #324 defers these rows to the next
UTC midnight instead of requeueing them; PR #342 records the
verification rejection leg (`last leg: …`) for the verification family.
