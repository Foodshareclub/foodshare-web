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

import { getContext } from "./context.ts";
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
 * `metrics.api_requests` is fed through `public.record_request`. The edge
 * layer self-reports via `recordApiRequest` below: the client-reported path
 * was never implemented by any client, and the table stood empty (verified
 * 2026-12-15: zero rows, no writer) while the error-rate/p95 watchdogs read
 * it. An empty window therefore means the edge served no requests in it --
 * returning zeroes would publish a measured-looking zero for a window with
 * no data.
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

export interface ApiRequestRecord {
  endpoint: string;
  method: string;
  statusCode: number | null;
  responseTimeMs: number;
  errorType?: string | null;
  appPlatform?: string | null;
  appVersion?: string | null;
}

/**
 * Record one API request through `public.record_request` (best-effort).
 *
 * Fire-and-forget: failures are logged and swallowed, never propagated --
 * observability must not break responses. Called from `trackRequest().end()`
 * so every request served through the shared handler factory lands in
 * `metrics.api_requests`, the source `get_error_rate`/`get_p95_latency` (and
 * the api-v1-alerts cron watchdogs) read.
 */
export async function recordApiRequest(rec: ApiRequestRecord): Promise<void> {
  try {
    const supabase = getSupabaseClient();
    // Land the W3C trace id of the request that produced this row so
    // metrics.api_requests is queryable by the same trace id the edge logs
    // carry (one trace id spans web -> edge -> DB). NULL when there is no
    // request context (cron, background jobs).
    const traceId = getContext()?.traceId ?? null;
    // Per-request cache outcome (t_3e5f4baa audit): the cache layers stamp
    // the context via markCacheHit(); without this read every row fell to
    // the column's DEFAULT false and the hit-rate watchdog read a silent
    // zero across all endpoints. false when no cache layer served the
    // request — the truthful default, not a missing measurement.
    const cacheHit = getContext()?.cacheHit ?? false;
    // The production app_platform column is NOT NULL (DEFAULT 'unknown'):
    // an explicit null bypasses the column default, fails the INSERT with
    // SQLSTATE 23502, and drops the whole best-effort row together with
    // its trace id (t_7e384950 review). Default on the wire instead.
    // (Comment kept OUT of the rpc payload literal: the rpc-signatures
    // audit splits the literal on commas and does not strip comments.)
    const { error } = await supabase.rpc("record_request", {
      p_endpoint: rec.endpoint,
      p_method: rec.method,
      p_response_time_ms: Math.max(0, Math.round(rec.responseTimeMs)),
      p_app_platform: rec.appPlatform ?? "unknown",
      p_app_version: rec.appVersion ?? null,
      p_status_code: rec.statusCode,
      p_error_type: rec.errorType ??
        (rec.statusCode !== null && rec.statusCode >= 400 ? `http_${rec.statusCode}` : null),
      p_cache_hit: cacheHit,
      p_request_size: null,
      p_response_size: null,
      p_trace_id: traceId,
    });
    if (error) logger.error("Failed to record api request:", { error });
  } catch (error) {
    logger.error("Failed to record api request:", { error });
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
