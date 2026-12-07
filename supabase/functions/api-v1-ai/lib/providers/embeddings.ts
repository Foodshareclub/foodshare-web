/**
 * Text embeddings for api-v1-ai.
 *
 * Delegates to the shared provider chain, whose first provider is the
 * runtime's local gte-small ONNX model. The previous implementation called
 * Z.AI directly with `embedding-3`; the production account answers
 * `400 / 1211 Unknown Model` for it, so the route failed even though a local
 * embedder was available.
 */

import { generateEmbeddings } from "../../../_shared/embeddings.ts";

export async function embedTexts(input: string | string[]) {
  const texts = Array.isArray(input) ? input : [input];
  const result = await generateEmbeddings(texts);

  return {
    embeddings: result.embeddings,
    model: result.model,
    dimensions: result.dimensions,
    usage: { totalTokens: 0 },
    provider: result.provider,
  };
}
