/**
 * Health and metrics endpoints for the subscription webhook. Extracted
 * verbatim from webhook.ts (t_a614e5d2 split).
 */

import { getAllCircuitStatuses, isCircuitHealthy } from "../../_shared/circuit-breaker.ts";
import { getErrorStats } from "../../_shared/error-tracking.ts";
import { getHealthMetrics, getMetricsSummary } from "../../_shared/performance.ts";
import { DEDUP_MAX_SIZE } from "./config.ts";
import { handlers } from "./detect.ts";
import { dedupCache, rateLimitCache } from "./guards.ts";
import { metrics } from "./metrics.ts";

// =============================================================================
// Health & Metrics (exported)
// =============================================================================

export function getWebhookHealthData(_req: Request): Record<string, unknown> {
  const circuitStatuses = getAllCircuitStatuses();
  const dbCircuitHealthy = isCircuitHealthy("subscription-db");

  const lastEventAge = metrics.lastProcessedAt
    ? Date.now() - new Date(metrics.lastProcessedAt).getTime()
    : null;
  const isStale = lastEventAge && lastEventAge > 24 * 60 * 60 * 1000;

  const errorRate = metrics.requestsTotal > 10
    ? (metrics.requestsError / metrics.requestsTotal) * 100
    : 0;
  const highErrorRate = errorRate > 10;

  let status: "healthy" | "degraded" | "unhealthy" = "healthy";
  const issues: string[] = [];

  if (!dbCircuitHealthy) {
    status = "unhealthy";
    issues.push("database_circuit_open");
  }
  if (highErrorRate) {
    status = status === "unhealthy" ? "unhealthy" : "degraded";
    issues.push("high_error_rate");
  }
  if (isStale) {
    status = status === "unhealthy" ? "unhealthy" : "degraded";
    issues.push("stale_data");
  }

  return {
    webhook: {
      status,
      issues,
      platforms: handlers.map((h) => h.platform),
      checks: {
        database: dbCircuitHealthy,
        errorRate: Math.round(errorRate * 100) / 100,
        lastEventAge: lastEventAge ? Math.round(lastEventAge / 1000) : null,
        dedupCacheSize: dedupCache.size,
        rateLimitCacheSize: rateLimitCache.size,
      },
      circuits: Object.entries(circuitStatuses).reduce((acc, [name, state]) => {
        acc[name] = {
          state: state.state,
          failures: state.failures,
          totalRequests: state.totalRequests,
          failureRate: state.totalRequests > 0
            ? Math.round((state.totalFailures / state.totalRequests) * 100)
            : 0,
        };
        return acc;
      }, {} as Record<string, unknown>),
    },
  };
}

export function getWebhookMetricsData(): Record<string, unknown> {
  const errorStats = getErrorStats();
  const performanceMetrics = getMetricsSummary();
  const healthMetrics = getHealthMetrics();

  const successRate = metrics.requestsTotal > 0
    ? ((metrics.requestsSuccess / metrics.requestsTotal) * 100).toFixed(2)
    : "0.00";

  const churnRate = metrics.revenueEvents.subscriptions > 0
    ? ((metrics.revenueEvents.cancellations /
      metrics.revenueEvents.subscriptions) * 100).toFixed(2)
    : "0.00";

  const graceRecoveryRate = metrics.revenueEvents.billingIssues > 0
    ? ((metrics.revenueEvents.graceRecoveries /
      metrics.revenueEvents.billingIssues) * 100).toFixed(
        2,
      )
    : "0.00";

  return {
    webhook: {
      ...metrics,
      successRate: `${successRate}%`,
    },
    revenue: {
      events: metrics.revenueEvents,
      churnRate: `${churnRate}%`,
      graceRecoveryRate: `${graceRecoveryRate}%`,
      netSubscriptions: metrics.revenueEvents.subscriptions -
        metrics.revenueEvents.cancellations,
    },
    errors: {
      total: errorStats.total,
      bySeverity: errorStats.bySeverity,
      recentAlerts: errorStats.recentAlerts,
    },
    performance: {
      operations: performanceMetrics.slice(0, 10),
      memory: healthMetrics.memory,
      uptime: healthMetrics.uptime,
      latency: {
        avg: metrics.avgLatencyMs,
        p95: metrics.p95LatencyMs,
      },
    },
    cache: {
      dedupCacheSize: dedupCache.size,
      dedupMaxSize: DEDUP_MAX_SIZE,
      rateLimitCacheSize: rateLimitCache.size,
    },
  };
}
