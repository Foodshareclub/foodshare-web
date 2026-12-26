/**
 * Metrics Read Handler (GET)
 *
 * Admin-gated JSON snapshot or Prometheus scrape.
 * Extracted from `api-v1-metrics/index.ts` — no logic changes.
 */

import { type HandlerContext, ok } from "../../../_shared/api-handler.ts";
import { ForbiddenError } from "../../../_shared/errors.ts";
import type { createHealthHandler } from "../../../_shared/health-handler.ts";
import { requireServiceAuth } from "../../../_shared/service-auth.ts";
import { logger } from "../../../_shared/logger.ts";
import { getActiveUsers, getRequestMetrics } from "../queries.ts";
import { generatePrometheusMetrics } from "../prometheus.ts";
import type { MetricsQuery } from "../schemas.ts";
import type { MetricsResponse, WebVitalsSummary } from "../types.ts";

export async function handleGetMetrics(
  ctx: HandlerContext<unknown, MetricsQuery>,
  healthCheck: ReturnType<typeof createHealthHandler>,
): Promise<Response> {
  // Health check
  const url = new URL(ctx.request.url);
  if (url.pathname.endsWith("/health")) {
    return healthCheck(ctx);
  }

  const { supabase, userId, query, ctx: requestCtx } = ctx;

  // Platform activity counts are not public. An admin JWT keeps the dashboard
  // working; a cron or service credential covers a metrics scraper. An
  // anonymous caller is rejected before any query runs.
  if (!userId) {
    requireServiceAuth(ctx.request);
  }

  // Check admin role if authenticated
  if (userId) {
    // Roles live in `user_roles` (profile_id → role_id → roles.name); they
    // are not a column on `profiles`. Selecting `profiles.role` raised a
    // column error, `profile` came back undefined, and the check below
    // failed closed — so the metrics endpoint answered 403 to every caller,
    // administrators included. Same shape as `api-v1-admin`.
    const { data: userRoles } = await supabase
      .from("user_roles")
      .select("roles!inner(name)")
      .eq("profile_id", userId);

    const roles = (userRoles ?? [])
      .map((r) => (r as { roles?: { name?: string } | null }).roles?.name)
      .filter((n): n is string => typeof n === "string");

    if (!roles.includes("admin") && !roles.includes("superadmin")) {
      throw new ForbiddenError("Admin access required for metrics");
    }
  }

  // Fetch metrics in parallel. One get_error_rate RPC per window supplies both
  // the request count and the error rate from the live telemetry.
  const [
    webVitalsResult,
    requestMetrics5m,
    requestMetrics1h,
    requestMetrics24h,
    activeUsers5m,
    activeUsers1h,
    activeUsers24h,
  ] = await Promise.all([
    supabase.rpc("get_web_vitals_summary", { p_hours: 24 }),
    getRequestMetrics(supabase, 5),
    getRequestMetrics(supabase, 60),
    getRequestMetrics(supabase, 1440),
    getActiveUsers(supabase, 5),
    getActiveUsers(supabase, 60),
    getActiveUsers(supabase, 1440),
  ]);
  const errorRate5m = requestMetrics5m?.errorRate ?? null;
  const errorRate1h = requestMetrics1h?.errorRate ?? null;
  const errorRate24h = requestMetrics24h?.errorRate ?? null;
  const requestCount5m = requestMetrics5m?.requestCount ?? null;
  const requestCount1h = requestMetrics1h?.requestCount ?? null;
  const requestCount24h = requestMetrics24h?.requestCount ?? null;

  if (webVitalsResult.error) {
    // The web-vitals summary is one leg of the admin dashboard. A failed
    // read must not masquerade as "no vitals recorded": log it so an
    // empty panel is diagnosable, and report the rest of the metrics.
    logger.warn("Web vitals summary unavailable", {
      error: webVitalsResult.error.message,
    });
  }
  const webVitals: WebVitalsSummary[] = webVitalsResult.data || [];

  // `get_error_rate` reads the recorded request telemetry. No rows in 24h (or
  // a failed read) means there is no source to measure; the zero fallbacks
  // below are then omitted/null'd, not published as observed traffic.
  const requestMetricsAvailable = (requestCount24h ?? 0) > 0 &&
    [
      errorRate5m,
      errorRate1h,
      errorRate24h,
      requestCount5m,
      requestCount1h,
    ].every((value) => value !== null);
  const activeUsersAvailable = [activeUsers5m, activeUsers1h, activeUsers24h]
    .every((value) => value !== null);

  // JSON format
  if (query.format === "json") {
    const response: MetricsResponse = {
      webVitals,
      errorRate: {
        last5Min: requestMetricsAvailable ? (errorRate5m ?? 0) : null,
        last1Hour: requestMetricsAvailable ? (errorRate1h ?? 0) : null,
        last24Hours: requestMetricsAvailable ? (errorRate24h ?? 0) : null,
      },
      requestCount: {
        last5Min: requestMetricsAvailable ? (requestCount5m ?? 0) : null,
        last1Hour: requestMetricsAvailable ? (requestCount1h ?? 0) : null,
        last24Hours: requestMetricsAvailable ? (requestCount24h ?? 0) : null,
      },
      requestMetricsAvailable,
      activeUsers: {
        last5Min: activeUsersAvailable ? (activeUsers5m ?? 0) : null,
        last1Hour: activeUsersAvailable ? (activeUsers1h ?? 0) : null,
        last24Hours: activeUsersAvailable ? (activeUsers24h ?? 0) : null,
      },
      timestamp: new Date().toISOString(),
    };

    return ok(response, ctx, {
      cacheTTL: 60,
    });
  }

  // Prometheus text format (default)
  const prometheusMetrics = generatePrometheusMetrics(webVitals, {
    errorRate5m: errorRate5m ?? 0,
    errorRate1h: errorRate1h ?? 0,
    errorRate24h: errorRate24h ?? 0,
    activeUsers5m: activeUsers5m ?? 0,
    activeUsers1h: activeUsers1h ?? 0,
    activeUsers24h: activeUsers24h ?? 0,
    activeUsersAvailable,
    requestCount5m: requestCount5m ?? 0,
    requestCount1h: requestCount1h ?? 0,
    requestCount24h: requestCount24h ?? 0,
    requestMetricsAvailable,
  });

  logger.info("Metrics exported", {
    format: "prometheus",
    vitalsCount: webVitals.length,
    requestId: requestCtx?.requestId,
  });

  // Return Prometheus format directly
  return new Response(prometheusMetrics, {
    status: 200,
    headers: {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
      "Cache-Control": "no-cache, max-age=60",
    },
  });
}
