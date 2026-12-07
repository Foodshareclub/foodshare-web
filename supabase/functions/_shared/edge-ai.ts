/**
 * Supabase.ai Edge ONNX Session
 *
 * The edge runtime exposes `Supabase.ai.Session`, which runs `gte-small`
 * locally: no API key, no network hop and no per-token cost. Two callers need
 * the same lazy session (the shared embedding chain and api-v1-vector-search),
 * so it lives here instead of being re-implemented in each function.
 *
 * The cache is keyed by the runtime's `Supabase` host object so a replaced
 * host (tests, a reloaded runtime) never reuses a stale session.
 *
 * @module _shared/edge-ai
 */

import { logger } from "./logger.ts";

export interface SupabaseAiSession {
  run(
    text: string,
    options?: { mean_pool?: boolean; normalize?: boolean },
  ): Promise<ArrayLike<number>>;
}

export interface SupabaseGlobal {
  Supabase?: {
    ai?: {
      Session: new (model: string) => SupabaseAiSession;
    };
  };
}

let edgeAiSession: SupabaseAiSession | null = null;
let sessionHost: SupabaseGlobal["Supabase"];

function supabaseHost(): SupabaseGlobal["Supabase"] {
  return (globalThis as unknown as SupabaseGlobal).Supabase;
}

/** Does this runtime expose the local ONNX model at all? */
export function isSupabaseAiAvailable(): boolean {
  try {
    return typeof supabaseHost()?.ai?.Session !== "undefined";
  } catch {
    return false;
  }
}

/** The local ONNX session, or null when the runtime does not expose it. */
export function getEdgeAiSession(): SupabaseAiSession | null {
  const host = supabaseHost();
  if (edgeAiSession && host === sessionHost) return edgeAiSession;

  // A replaced host invalidates the cached session.
  edgeAiSession = null;
  sessionHost = host;
  if (typeof host?.ai?.Session === "undefined") return null;

  try {
    edgeAiSession = new host.ai.Session("gte-small");
  } catch (error) {
    logger.warn("Failed to initialize Supabase.ai edge session", {
      error: error instanceof Error ? error.message : String(error),
    });
  }
  return edgeAiSession;
}
