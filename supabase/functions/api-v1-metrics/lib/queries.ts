/**
 * Metrics DB Queries
 *
 * Windowed request-metrics / active-user probes. A failed request-telemetry
 * read returns null, not 0: a read failure is unknown, not a measured
 * zero-request or zero-error window. The handler folds nulls into
 * `requestMetricsAvailable` and omits the family where it can.
 * Extracted from `api-v1-metrics/index.ts`.
 */

import type { getSupabaseClient } from "../../_shared/supabase.ts";

type Supabase = ReturnType<typeof getSupabaseClient>;

export interface RequestMetricsWindow {
  errorRate: number;
  requestCount: number;
}

/**
 * Read one request-metrics window from `public.get_error_rate`.
 *
 * That RPC is the live source for both the error rate and `total_requests`.
 * The previous path queried the `metrics` schema directly (not exposed by the
 * production PostgREST: PGRST106) and then fell back to
 * `public.get_request_count` (does not exist: PGRST202), so every window came
 * back null and the endpoint always reported `requestMetricsAvailable: false`.
 */
export async function getRequestMetrics(
  supabase: Supabase,
  minutes: number,
): Promise<RequestMetricsWindow | null> {
  try {
    const { data, error } = await supabase.rpc("get_error_rate", {
      p_minutes: minutes,
    });
    if (error) return null;
    // The RPC returns a single row (PostgREST wraps it in an array); read both
    // fields from that row so the request count and error rate stay consistent.
    const row = (Array.isArray(data) ? data[0] : data) as
      | {
        total_requests?: number | string | null;
        error_rate?: number | string | null;
      }
      | undefined;
    if (!row || typeof row !== "object") return null;
    const requestCount = Number(row.total_requests);
    if (!Number.isFinite(requestCount)) return null;
    const errorRate = Number(row.error_rate);
    return {
      errorRate: Number.isFinite(errorRate) ? errorRate : 0,
      requestCount,
    };
  } catch {
    return null;
  }
}

export async function getActiveUsers(
  supabase: Supabase,
  minutes: number,
): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from("profiles")
      .select("id", { count: "exact", head: true })
      // `last_seen_at`, not `last_active_at`: that is the column profiles
      // has. The old name made PostgREST reject the statement, so this
      // active-user count was always zero.
      .gte(
        "last_seen_at",
        new Date(Date.now() - minutes * 60 * 1000).toISOString(),
      );

    if (error) return null;
    return count || 0;
  } catch {
    return null;
  }
}
