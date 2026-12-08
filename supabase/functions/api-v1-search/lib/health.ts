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
