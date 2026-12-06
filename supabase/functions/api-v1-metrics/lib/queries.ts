/**
 * Metrics DB Queries
 *
 * Windowed error-rate / active-user / request-count probes with safe
 * fallbacks (return 0 rather than failing the scrape).
 * Extracted from `api-v1-metrics/index.ts` — no logic changes.
 */

import type { getSupabaseClient } from "../../_shared/supabase.ts";

type Supabase = ReturnType<typeof getSupabaseClient>;

/**
 * Whether the client-reported request table has rows in the window.
 *
 * `false` means "there is no telemetry to measure" (empty or unreadable), not
 * "the API served zero requests". The request-count and error-rate fallbacks
 * below are zeroes; callers use this flag to mark those values unavailable
 * instead of presenting a fallback as a measurement.
 */
export async function hasRequestTelemetry(
  supabase: Supabase,
  minutes: number = 1440,
): Promise<boolean> {
  try {
    const since = new Date(Date.now() - minutes * 60 * 1000).toISOString();
    const { count, error } = await supabase
      .schema("metrics")
      .from("api_requests")
      .select("id", { count: "exact", head: true })
      .gte("created_at", since);

    if (error) return false;
    return (count ?? 0) > 0;
  } catch {
    return false;
  }
}

export async function getErrorRate(
  supabase: Supabase,
  minutes: number,
): Promise<number> {
  try {
    const { data, error } = await supabase.rpc("get_error_rate", {
      p_minutes: minutes,
    });
    if (error) return 0;
    // The RPC returns a single row, not a scalar: reading the rate out of
    // it keeps this consistent with `_shared/metrics.ts`, which reads the
    // same row's `error_rate` field.
    const row = data?.[0] as { error_rate: number } | undefined;
    return row?.error_rate || 0;
  } catch {
    return 0;
  }
}

export async function getActiveUsers(
  supabase: Supabase,
  minutes: number,
): Promise<number> {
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

    if (error) return 0;
    return count || 0;
  } catch {
    return 0;
  }
}

export async function getRequestCount(
  supabase: Supabase,
  minutes: number,
): Promise<number> {
  try {
    const since = new Date(Date.now() - minutes * 60 * 1000).toISOString();

    const { count, error } = await supabase
      .schema("metrics")
      .from("api_requests")
      .select("id", { count: "exact", head: true })
      .gte("created_at", since);

    if (error) {
      // The metrics RPC lives in the `metrics` schema, which the generated
      // public types do not enumerate. The cast is the typed-client
      // boundary, not a suppression: the result is narrowed below.
      const { data, error: rpcError } = await supabase.rpc(
        "get_request_count" as Parameters<Supabase["rpc"]>[0],
        {
          p_minutes: minutes,
        },
      );

      if (rpcError) return 0;
      // The RPC is not in the local catalog; it returns an integer count.
      return (data as unknown as number | null) || 0;
    }

    return count || 0;
  } catch {
    return 0;
  }
}
