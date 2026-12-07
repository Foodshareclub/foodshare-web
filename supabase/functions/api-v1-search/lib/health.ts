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
