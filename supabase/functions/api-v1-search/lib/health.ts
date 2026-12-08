/**
 * Search health status.
 *
 * The vector store is optional infrastructure: text, hybrid and fuzzy search
 * plus every embedding provider can be healthy while semantic mode is not
 * provisioned. That is `degraded`, not `unhealthy` -- a readiness check must
 * not report the search service down because an optional mode is missing.
 *
 * `unhealthy` means the service cannot search at all (no embedding provider)
 * or a vector store is configured but failing.
 */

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
 * Probe the vector store for the health route.
 *
 * The breaker state alone is not health: a store with a wrong URL or token has
 * never failed a request, so its breaker is closed and `isHealthy()` answered
 * true while every search would fail. Reading the index size makes the answer
 * earned, and exposes an empty index -- provisioned but not yet populated --
 * which otherwise looks identical to a populated one from the outside.
 *
 * A configured store that cannot be read is unhealthy; a store that is not
 * configured is not (that is `degraded`, and text search still works).
 */
export async function probeVectorStore(
  getClient: () => {
    stats(timeoutMs?: number): Promise<{ vectorCount: number }>;
  },
): Promise<VectorProbe> {
  let client: ReturnType<typeof getClient>;
  try {
    client = getClient();
  } catch {
    return { configured: false, healthy: false, vectors: null };
  }

  try {
    const stats = await client.stats(2_000);
    return {
      configured: true,
      healthy: true,
      vectors: stats.vectorCount,
    };
  } catch {
    return { configured: true, healthy: false, vectors: null };
  }
}

export function searchStatus(
  input: SearchHealthInput,
): "healthy" | "degraded" | "unhealthy" {
  if (!input.anyEmbeddingHealthy) return "unhealthy";
  if (input.vectorConfigured && !input.vectorHealthy) return "unhealthy";
  if (!input.vectorConfigured || input.someEmbeddingUnhealthy) {
    return "degraded";
  }
  return "healthy";
}
