/**
 * Health Module - Storage Health Checker
 *
 * Checks Supabase storage connectivity and response time.
 */

import { SupabaseClient } from "@supabase/supabase-js";
import { TIMEOUT_DEFAULTS, withTimeout } from "../../timeout.ts";
import { HealthStatus, ServiceHealth, STORAGE_DEGRADED_THRESHOLD_MS } from "../types.ts";

/**
 * Check storage health by listing buckets
 * @param supabase - Supabase client instance
 * @returns Service health result
 */
export async function checkStorage(
  supabase: SupabaseClient,
): Promise<ServiceHealth> {
  const start = performance.now();

  try {
    // A storage outage must not hold the diagnostic open until the worker's
    // five-minute limit; the probe needs an answer, even if it is "unhealthy".
    const { error } = await withTimeout(
      supabase.storage.listBuckets(),
      TIMEOUT_DEFAULTS.health,
      "storage bucket listing",
    );
    const responseTimeMs = Math.round(performance.now() - start);

    if (error) {
      return {
        service: "storage",
        status: "unhealthy",
        responseTimeMs,
        error: error.message,
      };
    }

    const status: HealthStatus = responseTimeMs > STORAGE_DEGRADED_THRESHOLD_MS
      ? "degraded"
      : "healthy";
    return { service: "storage", status, responseTimeMs };
  } catch (error) {
    return {
      service: "storage",
      status: "unhealthy",
      responseTimeMs: Math.round(performance.now() - start),
      error: error instanceof Error ? error.message : "Connection failed",
    };
  }
}
