/**
 * Metrics Collection Client
 *
 * Provides fire-and-forget metrics recording for Edge Functions.
 * Records to the metrics schema for observability dashboards.
 *
 * Features:
 * - Async, non-blocking metric recording
 * - Health check result recording
 */

import { getSupabaseClient } from "./supabase.ts";
import { logger } from "./logger.ts";

export interface MetricsWindowSummary {
  errorRate: number;
  p95Latency: number;
  totalRequests: number;
}

/**
 * Summarize one aggregate window, or return null when it has no rows.
 *
 * The only writer of `metrics.api_requests` is `public.record_request`, which
 * client apps are intended to call; the edge layer never records its own
 * traffic there. An empty window therefore does not mean "the API served no
 * requests" — it means there is no client-reported telemetry to summarize.
 * Returning zeroes would make /full publish a measured-looking zero that the
 * Prometheus request counters contradict in the same minute.
 */
export function summarizeMetricsWindow(
  row: { total_requests: number; error_rate: number } | undefined,
  p95Latency: number | null | undefined,
): MetricsWindowSummary | null {
  const totalRequests = Number(row?.total_requests) || 0;

  if (totalRequests === 0) {
    return null;
  }

  return {
    errorRate: Number(row?.error_rate) || 0,
    p95Latency: Number(p95Latency) || 0,
    totalRequests,
  };
}

/**
 * Get metrics summary from database
 */
export async function getMetricsSummary(
  minutes: number = 5,
  client?: ReturnType<typeof getSupabaseClient>,
): Promise<MetricsWindowSummary | null> {
  try {
    // Resolve the default client inside the try: a missing SUPABASE_URL or
    // service-role key is an unavailable measurement, and this function's
    // contract is null — not a rejected promise.
    const supabase = client ?? getSupabaseClient();

    const [errorRateResult, p95Result] = await Promise.all([
      supabase.rpc("get_error_rate", { p_minutes: minutes }),
      supabase.rpc("get_p95_latency", { p_minutes: minutes }),
    ]);

    if (errorRateResult.error || p95Result.error) {
      logger.error("Failed to get metrics summary:", {
        error: errorRateResult.error || p95Result.error,
      });
      return null;
    }

    return summarizeMetricsWindow(
      errorRateResult.data?.[0] as
        | { total_requests: number; error_rate: number }
        | undefined,
      p95Result.data as number | null | undefined,
    );
  } catch (error) {
    logger.error("Failed to get metrics summary:", { error });
    return null;
  }
}

/**
 * Record health check result
 */
export async function recordHealthCheck(
  service: string,
  status: "healthy" | "degraded" | "unhealthy",
  responseTimeMs: number,
  details?: Record<string, unknown>,
  errorMessage?: string,
): Promise<void> {
  try {
    const supabase = getSupabaseClient();

    await supabase
      .schema("metrics")
      .from("health_checks")
      .insert({
        service,
        status,
        response_time_ms: responseTimeMs,
        details: details || {},
        error_message: errorMessage,
      });
  } catch (error) {
    logger.error("Failed to record health check:", { error });
  }
}
