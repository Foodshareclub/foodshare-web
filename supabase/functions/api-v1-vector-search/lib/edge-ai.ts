/**
 * Edge AI Session + Provider Secrets
 *
 * Re-exports the shared Supabase.ai ONNX session and hosts the Vault/ENV key
 * accessors used by the vector-search providers. The session implementation
 * lives in `_shared/edge-ai.ts` so every function shares one lazy model.
 */

import { getSecretSync } from "../../_shared/vault.ts";

export {
  getEdgeAiSession,
  isSupabaseAiAvailable,
  type SupabaseAiSession,
  type SupabaseGlobal,
} from "../../_shared/edge-ai.ts";

export function getZaiKey(): string {
  return getSecretSync("ZAI_API_KEY") || Deno.env.get("ZAI_API_KEY") || "";
}

export function getGroqKey(): string {
  return getSecretSync("GROQ_API_KEY") || Deno.env.get("GROQ_API_KEY") || "";
}

export function getHfKey(): string {
  return (
    getSecretSync("HUGGINGFACE_ACCESS_TOKEN") ||
    Deno.env.get("HUGGINGFACE_ACCESS_TOKEN") ||
    ""
  );
}
