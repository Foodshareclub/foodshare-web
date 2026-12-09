/**
 * Search health status.
 *
 * The vector store is optional infrastructure: text, hybrid and fuzzy search
 * plus every embedding provider can be healthy while semantic mode is not
 * provisioned. That is `degraded`, not `unhealthy` -- a readiness check must
 * not report the search service down because an optional mode is missing.
 *
 * An open vector breaker is also `degraded`: the store may answer a probe, but
 * semantic mode is falling back to text until the breaker closes. Health must
 * not call that `healthy` while responses carry `fallback: "text"`.
 *
 * `unhealthy` means the service cannot search at all (no embedding provider)
 * or a configured vector store cannot be read.
 */

import type { UpstashBreakerState } from "../../_shared/upstash-breaker.ts";

export interface ProviderHealth {
  configured: boolean;
  healthy: boolean;
}

/**
 * A provider that is not configured is not a fault. Counting it as one made
 * `healthy` unreachable: this deployment has no HuggingFace token, so every
 * health read would stay `degraded` even after the vector store is provisioned.
 */
export function hasUnhealthyConfiguredProvider(
  health: Record<string, ProviderHealth>,
): boolean {
  return Object.values(health).some((p) => p.configured && !p.healthy);
}

export interface SearchHealthInput {
  vectorConfigured: boolean;
  vectorHealthy: boolean;
  vectorBreakerOpen: boolean;
  anyEmbeddingHealthy: boolean;
  someEmbeddingUnhealthy: boolean;
}

export interface VectorProbe {
  configured: boolean;
  healthy: boolean;
  /** Vectors in the index, or null when it could not be read. */
  vectors: number | null;
}

/**
 * How long a probe answer is reused. The health route is public and the index
 * has a daily query allowance, so a monitor polling every few seconds must not
 * spend one query per call.
 */
export const VECTOR_PROBE_TTL_MS = 60_000;

let cachedProbe: { at: number; value: VectorProbe } | null = null;

/** Clear the probe cache. Tests use it; production never needs to. */
export function resetVectorProbeCache(): void {
  cachedProbe = null;
}

/**
 * Probe the vector store for the health route.
 *
 * The breaker state alone is not health: a store with a wrong URL or token has
 * never failed a request, so its breaker is closed while every search would
 * fail. Reading the index size makes the answer earned, and exposes an empty
 * index -- provisioned but not yet populated -- which otherwise looks
 * identical to a populated one from the outside.
 *
 * The read uses the client's breaker-free `probe()`, so a health check can
 * never open the breaker that semantic search depends on. The breaker state is
 * read separately by the caller, because it can change between cached probes.
 */
export async function probeVectorStore(
  getClient: () => {
    probe(timeoutMs?: number): Promise<{ vectorCount: number }>;
  },
  now = Date.now(),
): Promise<VectorProbe> {
  if (cachedProbe && now - cachedProbe.at < VECTOR_PROBE_TTL_MS) {
    return cachedProbe.value;
  }

  const value = await probeUncached(getClient);
  cachedProbe = { at: now, value };
  return value;
}

async function probeUncached(
  getClient: () => {
    probe(timeoutMs?: number): Promise<{ vectorCount: number }>;
  },
): Promise<VectorProbe> {
  let client: ReturnType<typeof getClient>;
  try {
    client = getClient();
  } catch {
    return { configured: false, healthy: false, vectors: null };
  }

  try {
    const stats = await client.probe(2_000);
    return {
      configured: true,
      healthy: true,
      vectors: stats.vectorCount,
    };
  } catch {
    return { configured: true, healthy: false, vectors: null };
  }
}

export interface SearchHealthPayloadInput {
  version: string;
  activeProvider: string | null;
  embeddings: Record<string, ProviderHealth>;
  vector: VectorProbe;
  vectorBreaker: UpstashBreakerState;
  cache: unknown;
}

/** Build the public health payload from already-collected inputs. */
export function searchHealthPayload(
  input: SearchHealthPayloadInput,
): Record<string, unknown> {
  const anyEmbeddingHealthy = Object.values(input.embeddings).some(
    (e) => e.healthy,
  );

  return {
    status: searchStatus({
      vectorConfigured: input.vector.configured,
      vectorHealthy: input.vector.healthy,
      vectorBreakerOpen: input.vectorBreaker !== "closed",
      anyEmbeddingHealthy,
      someEmbeddingUnhealthy: hasUnhealthyConfiguredProvider(input.embeddings),
    }),
    version: input.version,
    activeProvider: input.activeProvider,
    embeddings: input.embeddings,
    vector: { ...input.vector, breaker: input.vectorBreaker },
    cache: input.cache,
  };
}

export function searchStatus(
  input: SearchHealthInput,
): "healthy" | "degraded" | "unhealthy" {
  if (!input.anyEmbeddingHealthy) return "unhealthy";
  if (input.vectorConfigured && !input.vectorHealthy) return "unhealthy";
  if (
    !input.vectorConfigured ||
    input.vectorBreakerOpen ||
    input.someEmbeddingUnhealthy
  ) {
    return "degraded";
  }
  return "healthy";
}
