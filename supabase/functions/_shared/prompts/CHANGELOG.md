# Prompt change log

Every LLM prompt the backend sends lives in `registry.ts`, versioned
append-only. This file is the human-readable history: one row per version,
with the reason and the eval delta (or `—` when the prompt has no eval).

Rules, enforced by `__tests__/prompt-registry.test.ts`:

- A version row exists for **every** registry version, and every row here
  maps to a registry version. A prompt change that lacks a row fails CI.
- `contentSha256` in the registry is recomputed by the gate test; editing
  content without bumping the version fails CI.
- A change is therefore always: new version entry (new content + new hash +
  reason) + a row here + a reviewed PR diff. Silent drift is not possible.
- **Rollback** is a new version whose content restores a prior version's
  bytes (copy `content` + `contentSha256` from the history entry), with a
  row here stating the rollback and the eval delta that motivated it.
  History is never rewritten.
- Prompts with an eval (today: `listing-cover`) record the eval fingerprint
  and score means per version, measured through the production prompt path
  by the cover-eval harness (`__tests__/eval/run.ts`, t_8cf8287e).

## listing-cover

Image prompt for listing cover generation (z.ai `glm-image`). Evaluated by
the cover-eval harness; the fingerprint covers model + every prompt in
golden-set order.

| version | date       | reason                                                                                          | eval delta                                                                                              |
| ------- | ---------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1.0.0   | 2026-12-18 | Initial registry adoption (t_2097cb84): content unchanged from the pre-registry inline literal. | fingerprint `a79c98a5…bdaca5`, quality 1.000, safety 1.000 (18/18 cases pass), harness PR #128 baseline |

## listing-cover-hf

Fallback image prompt (HuggingFace `black-forest-labs/FLUX.1-schnell`),
used when the primary provider is unavailable. No eval harness yet.

| version | date       | reason                                                                                          | eval delta |
| ------- | ---------- | ----------------------------------------------------------------------------------------------- | ---------- |
| 1.0.0   | 2026-12-18 | Initial registry adoption (t_2097cb84): content unchanged from the pre-registry inline literal. | —          |

## listing-classification

System prompt for listing category classification (Groq
`openai/gpt-oss-20b`). No eval harness yet.

| version | date       | reason                                                                                          | eval delta |
| ------- | ---------- | ----------------------------------------------------------------------------------------------- | ---------- |
| 1.0.0   | 2026-12-18 | Initial registry adoption (t_2097cb84): content unchanged from the pre-registry inline literal. | —          |

## search-query-expansion

System prompt for search query expansion (Groq
`llama-3.3-70b-versatile`). No eval harness yet.

| version | date       | reason                                                                                          | eval delta |
| ------- | ---------- | ----------------------------------------------------------------------------------------------- | ---------- |
| 1.0.0   | 2026-12-18 | Initial registry adoption (t_2097cb84): content unchanged from the pre-registry inline literal. | —          |

## facility-photo-verify

Vision prompt for facility photo verification (OpenAI `gpt-4o`, Gemini
fallback). No eval harness yet.

| version | date       | reason                                                                                          | eval delta |
| ------- | ---------- | ----------------------------------------------------------------------------------------------- | ---------- |
| 1.0.0   | 2026-12-18 | Initial registry adoption (t_2097cb84): content unchanged from the pre-registry inline literal. | —          |
