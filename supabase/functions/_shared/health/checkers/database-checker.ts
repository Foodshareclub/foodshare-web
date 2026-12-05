/**
 * Health Module - Database Health Checker
 *
 * Checks database connectivity and response time.
 */

import { SupabaseClient } from "@supabase/supabase-js";
import {
  DATABASE_CHECK_TIMEOUT_MS,
  DATABASE_DEGRADED_THRESHOLD_MS,
  HealthStatus,
  ServiceHealth,
} from "../types.ts";

/**
 * Check database health by performing a simple query
 * @param supabase - Supabase client instance
 * @returns Service health result
 */
export async function checkDatabase(
  supabase: SupabaseClient,
): Promise<ServiceHealth> {
  const start = performance.now();

  try {
    // Readiness is a gate, so it has to answer. Without a timeout a hung
    // PostgREST leaves the request open until the worker's five-minute limit,
    // and the probe that needed a 503 gets a timeout instead.
    const { error } = await supabase
      .from("profiles")
      .select("id")
      .limit(1)
      .abortSignal(AbortSignal.timeout(DATABASE_CHECK_TIMEOUT_MS))
      .maybeSingle();

    const responseTimeMs = Math.round(performance.now() - start);

    if (error) {
      return {
        service: "database",
        status: "unhealthy",
        responseTimeMs,
        error: error.message,
      };
    }

    const status: HealthStatus = responseTimeMs > DATABASE_DEGRADED_THRESHOLD_MS
      ? "degraded"
      : "healthy";
    return { service: "database", status, responseTimeMs };
  } catch (error) {
    return {
      service: "database",
      status: "unhealthy",
      responseTimeMs: Math.round(performance.now() - start),
      error: error instanceof Error ? error.message : "Connection failed",
    };
  }
}
