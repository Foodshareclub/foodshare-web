/**
 * z.ai Embeddings Provider
 *
 * Extracted from `api-v1-ai/index.ts` — no logic changes.
 */

import { ServerError } from "../../../_shared/errors.ts";
import { getZaiKey } from "../config.ts";

export async function zaiEmbeddings(input: string | string[]) {
  const texts = Array.isArray(input) ? input : [input];

  // OpenAI-compatible route and model. `/api/v2/embeddings` is not a Z.AI
  // path, and `text-embedding-3-small` is an OpenAI model name: the request
  // used to fail before any embedding was produced.
  const res = await fetch("https://api.z.ai/api/paas/v4/embeddings", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getZaiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ input: texts, model: "embedding-3" }),
  });

  if (!res.ok) throw new ServerError(`z.ai error: ${res.status}`);
  // deno-lint-ignore no-explicit-any
  const data: any = await res.json();
  const embeddings = Array.isArray(data?.data)
    // deno-lint-ignore no-explicit-any
    ? data.data.map((d: any) => d?.embedding).filter((e: unknown) =>
      Array.isArray(e) && e.length > 0
    )
    : [];
  if (embeddings.length !== texts.length) {
    throw new ServerError("z.ai returned an invalid embedding response");
  }

  return {
    embeddings,
    model: data.model ?? "embedding-3",
    usage: { totalTokens: data.usage?.total_tokens ?? 0 },
    provider: "z.ai",
  };
}
