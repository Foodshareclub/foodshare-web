/**
 * Health check and monitoring handlers for api-v1-cache.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { AppError } from "../../_shared/errors.ts";
import { buildErrorResponse } from "../../_shared/response-adapter.ts";
import { requireInternalToken } from "../../_shared/internal-auth.ts";
import { getClientIp } from "../../_shared/request-ip.ts";
import { logger } from "../../_shared/logger.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import { isConfigured, notConfiguredReason } from "../../_shared/placeholder-config.ts";
import { type CheckResult, CONFIG, metrics, type ServiceCheckResult } from "./types.ts";
import { executeRedisCommand, getBreakerState, parseRedisInfo } from "./redis.ts";
import { redisBreaker } from "../../_shared/upstash-redis.ts";
import { classifyUpstashFailure, UPSTASH_TIMEOUT_MS } from "../../_shared/upstash-breaker.ts";
// =============================================================================
// Cached Redis health sample
// =============================================================================
//
// `?check=health` is polled every few minutes by the watchdog. A live sample
// is five Redis commands (PING plus four INFO reads), which on the free tier
// (500,000 requests a month) is a real share of the budget. So the detailed
// check reports from state it already has: the shared circuit breaker and the
// last successful sample, and only takes a new sample when that one is older
// than `HEALTH_SAMPLE_TTL_MS`. While the breaker skips Upstash it takes none.
export const HEALTH_SAMPLE_TTL_MS = 60 * 60 * 1000;
type DetailedHealth = Awaited<ReturnType<typeof performDetailedHealthCheck>>;
let healthSample: { takenAt: number; result: DetailedHealth } | null = null;
/** Test helper: forget the cached sample. */
export function resetHealthSample(): void {
  healthSample = null;
}

// =============================================================================
// Detailed Health Check
// =============================================================================

async function performDetailedHealthCheck(
  redisUrl: string,
  redisToken: string,
): Promise<{
  status: "healthy" | "degraded" | "unhealthy" | "critical";
  checks: Record<string, CheckResult>;
  metrics: {
    redis: Record<string, unknown>;
    performance: Record<string, unknown>;
  };
  alerts: Array<{ severity: string; component: string; message: string }>;
  recommendations: string[];
}> {
  const startTime = performance.now();
  const alerts: Array<
    { severity: string; component: string; message: string }
  > = [];
  const recommendations: string[] = [];

  // 1. Connectivity Check
  let connectivityCheck: CheckResult;
  try {
    const pingStart = performance.now();
    await executeRedisCommand(redisUrl, redisToken, ["PING"]);
    const pingLatency = performance.now() - pingStart;
    connectivityCheck = {
      status: "pass",
      value: `${Math.round(pingLatency)}ms`,
      message: "Redis connection successful",
    };
  } catch (error) {
    // Same contract as the service checks: fixed message in the response,
    // full error to the log. The connectivity error text is host-free in
    // the canonical mode (the URL lives in error.cause, never serialized);
    // the fixed message keeps it that way if that ever changes.
    logger.error("Redis connectivity check failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    connectivityCheck = {
      status: "fail",
      value: "N/A",
      message: "Connection failed",
    };
    alerts.push({
      severity: "critical",
      component: "connectivity",
      message: "Redis connection failure",
    });
  }

  // 2. Get Redis INFO
  let infoStats: Record<string, string> = {};
  let infoMemory: Record<string, string> = {};
  let infoClients: Record<string, string> = {};
  let infoServer: Record<string, string> = {};

  try {
    const [stats, memory, clients, server] = await Promise.all([
      executeRedisCommand(redisUrl, redisToken, ["INFO", "stats"]) as Promise<
        string
      >,
      executeRedisCommand(redisUrl, redisToken, ["INFO", "memory"]) as Promise<
        string
      >,
      executeRedisCommand(redisUrl, redisToken, ["INFO", "clients"]) as Promise<
        string
      >,
      executeRedisCommand(redisUrl, redisToken, ["INFO", "server"]) as Promise<
        string
      >,
    ]);
    infoStats = parseRedisInfo(stats);
    infoMemory = parseRedisInfo(memory);
    infoClients = parseRedisInfo(clients);
    infoServer = parseRedisInfo(server);
  } catch (error) {
    logger.error("Failed to get Redis INFO", { error });
  }

  // 3. Parse metrics
  const keyspaceHits = parseInt(infoStats.keyspace_hits || "0");
  const keyspaceMisses = parseInt(infoStats.keyspace_misses || "0");
  const totalOps = keyspaceHits + keyspaceMisses;
  const hitRate = totalOps > 0 ? keyspaceHits / totalOps : 0;

  const usedMemory = parseInt(infoMemory.used_memory || "0");
  const maxMemory = parseInt(infoMemory.maxmemory || "0") || usedMemory * 2;
  const memoryPercent = maxMemory > 0 ? (usedMemory / maxMemory) * 100 : 0;

  // 4. Latency Check
  const latencyMs = performance.now() - startTime;
  let latencyCheck: CheckResult;

  if (latencyMs < CONFIG.healthThresholds.latencyWarningMs) {
    latencyCheck = {
      status: "pass",
      value: Math.round(latencyMs),
      threshold: `<${CONFIG.healthThresholds.latencyWarningMs}ms`,
      message: "Latency is excellent",
    };
  } else if (latencyMs < CONFIG.healthThresholds.latencyCriticalMs) {
    latencyCheck = {
      status: "warn",
      value: Math.round(latencyMs),
      threshold: `<${CONFIG.healthThresholds.latencyCriticalMs}ms`,
      message: "Latency is elevated",
    };
    alerts.push({
      severity: "warning",
      component: "latency",
      message: `High latency: ${Math.round(latencyMs)}ms`,
    });
    recommendations.push("Consider using a closer Redis region");
  } else {
    latencyCheck = {
      status: "fail",
      value: Math.round(latencyMs),
      threshold: `<${CONFIG.healthThresholds.latencyCriticalMs}ms`,
      message: "Latency is critical",
    };
    alerts.push({
      severity: "critical",
      component: "latency",
      message: `Critical latency: ${Math.round(latencyMs)}ms`,
    });
  }

  // 5. Memory Check
  let memoryCheck: CheckResult;
  if (memoryPercent < CONFIG.healthThresholds.memoryWarningPercent) {
    memoryCheck = {
      status: "pass",
      value: `${Math.round(memoryPercent)}%`,
      message: `Memory healthy (${infoMemory.used_memory_human || "unknown"})`,
    };
  } else if (memoryPercent < CONFIG.healthThresholds.memoryCriticalPercent) {
    memoryCheck = {
      status: "warn",
      value: `${Math.round(memoryPercent)}%`,
      message: `Memory elevated (${infoMemory.used_memory_human || "unknown"})`,
    };
    alerts.push({
      severity: "warning",
      component: "memory",
      message: `High memory: ${Math.round(memoryPercent)}%`,
    });
    recommendations.push("Consider increasing memory or implementing eviction");
  } else {
    memoryCheck = {
      status: "fail",
      value: `${Math.round(memoryPercent)}%`,
      message: `Memory critical (${infoMemory.used_memory_human || "unknown"})`,
    };
    alerts.push({
      severity: "critical",
      component: "memory",
      message: `Critical memory: ${Math.round(memoryPercent)}%`,
    });
  }

  // 6. Hit Rate Check
  let hitRateCheck: CheckResult;
  if (hitRate >= CONFIG.healthThresholds.hitRateWarning) {
    hitRateCheck = {
      status: "pass",
      value: `${Math.round(hitRate * 100)}%`,
      message: "Hit rate excellent",
    };
  } else if (
    hitRate >= CONFIG.healthThresholds.hitRateCritical || totalOps <= 100
  ) {
    hitRateCheck = {
      status: "warn",
      value: `${Math.round(hitRate * 100)}%`,
      message: "Hit rate below optimal",
    };
    if (totalOps > 100) {
      alerts.push({
        severity: "warning",
        component: "hit_rate",
        message: `Low hit rate: ${Math.round(hitRate * 100)}%`,
      });
      recommendations.push("Review TTL settings and cache patterns");
    }
  } else {
    hitRateCheck = {
      status: "fail",
      value: `${Math.round(hitRate * 100)}%`,
      message: "Hit rate critically low",
    };
    alerts.push({
      severity: "error",
      component: "hit_rate",
      message: `Critical hit rate: ${Math.round(hitRate * 100)}%`,
    });
  }

  // 7. Circuit Breaker Check
  const breakerState = getBreakerState();
  const circuitBreakerCheck: CheckResult = {
    status: breakerState === "closed" ? "pass" : breakerState === "half-open" ? "warn" : "fail",
    value: breakerState,
    message: `Circuit breaker is ${breakerState}`,
  };
  // Determine overall status
  const checks = {
    connectivity: connectivityCheck,
    latency: latencyCheck,
    memory: memoryCheck,
    hitRate: hitRateCheck,
    circuitBreaker: circuitBreakerCheck,
  };
  const checkStatuses = Object.values(checks).map((c) => c.status);
  let overallStatus: "healthy" | "degraded" | "unhealthy" | "critical";

  if (checkStatuses.includes("fail")) {
    overallStatus = checkStatuses.filter((s) => s === "fail").length >= 2
      ? "critical"
      : "unhealthy";
  } else if (checkStatuses.includes("warn")) {
    overallStatus = "degraded";
  } else {
    overallStatus = "healthy";
  }

  return {
    status: overallStatus,
    checks,
    metrics: {
      redis: {
        memoryUsed: infoMemory.used_memory_human || "unknown",
        memoryPeak: infoMemory.used_memory_peak_human || "unknown",
        memoryPercent: Math.round(memoryPercent * 10) / 10,
        connectedClients: parseInt(infoClients.connected_clients || "0"),
        keyspaceHits,
        keyspaceMisses,
        hitRate: Math.round(hitRate * 1000) / 1000,
        evictedKeys: parseInt(infoStats.evicted_keys || "0"),
        uptimeSeconds: parseInt(infoServer.uptime_in_seconds || "0"),
      },
      performance: {
        avgLatencyMs: Math.round(latencyMs),
        totalRequests: metrics.totalRequests,
        successfulRequests: metrics.successfulRequests,
        failedRequests: metrics.failedRequests,
        circuitBreakerTrips: metrics.circuitBreakerTrips,
      },
    },
    alerts,
    recommendations,
  };
}

// =============================================================================
// Upstash Services Check
// =============================================================================

// Parsed JSON body of an Upstash REST response. The services disagree on
// shape: Redis returns `{ result: "PONG" }`, Vector/Search return
// `{ result: { vectorCount } }`, QStash returns an array (read via
// `length`), and failures carry an `error` string. The envelope names only
// the fields this code reads; each stays `unknown` until narrowed.
interface UpstashResponseData {
  result?: unknown;
  error?: unknown;
  length?: unknown;
}

/** `vectorCount` from a Vector/Search `{ result: { vectorCount } }` body, or `undefined` when the shape does not carry one. */
function vectorCountOf(data: UpstashResponseData): unknown {
  const result = data.result;
  if (typeof result === "object" && result !== null && "vectorCount" in result) {
    return result.vectorCount;
  }
  return undefined;
}

async function checkUpstashServices(
  supabase: ReturnType<typeof getSupabaseClient>,
): Promise<{
  success: boolean;
  summary: {
    total: number;
    healthy: number;
    unhealthy: number;
    skipped: number;
    avgResponseTime: number;
  };
  results: ServiceCheckResult[];
}> {
  // All Upstash services for cross-platform FoodShare apps (iOS, Android, Web)
  const { data: secrets } = await supabase.rpc(
    "get_secrets",
    {
      secret_names: [
        "UPSTASH_REDIS_REST_URL",
        "UPSTASH_REDIS_URL",
        "UPSTASH_REDIS_REST_TOKEN",
        "UPSTASH_REDIS_TOKEN",
        "UPSTASH_VECTOR_REST_URL",
        "UPSTASH_VECTOR_URL",
        "UPSTASH_VECTOR_REST_TOKEN",
        "UPSTASH_VECTOR_TOKEN",
        "QSTASH_URL",
        "QSTASH_REST_URL",
        "QSTASH_TOKEN",
        "QSTASH_REST_TOKEN",
        "UPSTASH_SEARCH_REST_URL",
        "UPSTASH_SEARCH_URL",
        "UPSTASH_SEARCH_REST_TOKEN",
        "UPSTASH_SEARCH_TOKEN",
      ],
    },
  );

  const getSecret = (...names: string[]): string => {
    for (const name of names) {
      const entry = secrets?.find((s) => s.name === name);
      const fromVault = entry && typeof entry.value === "string" ? entry.value : undefined;
      if (fromVault) return fromVault;
      const fromEnv = Deno.env.get(name);
      if (fromEnv) return fromEnv;
    }
    return "";
  };

  // Check a service - returns "skipped" if not configured (vs "error" for failures)
  const checkService = async (
    service: string,
    url: string,
    token: string,
    endpoint: string,
    validateFn: (
      data: UpstashResponseData,
      response: Response,
    ) => { ok: boolean; message: string },
  ): Promise<ServiceCheckResult & { skipped?: boolean }> => {
    // Redis shares the circuit breaker with the cache and translation paths.
    // While Upstash is being skipped the daily keep-alive must not spend a
    // command (or fail): it reports the skip and the next run tries again.
    const guardsRedis = service === "Redis" && isConfigured(url, token);
    if (guardsRedis && !redisBreaker().allow()) {
      return {
        service,
        status: "ok",
        message: "Skipped: Upstash circuit open (quota, auth or timeout), retrying after cool-down",
        skipped: true,
      };
    }
    if (!isConfigured(url, token)) {
      // A service whose value is the template's placeholder is not
      // configured. The estate's environment files are copied from the
      // templates, so they carry the example values, and the check used
      // to try to reach "your-instance.upstash.io" and report the
      // failure as a broken service -- which is a red health check for
      // an integration this estate does not have.
      return {
        service,
        status: "ok",
        message: notConfiguredReason(url, token),
        skipped: true,
      };
    }
    try {
      const startTime = Date.now();
      const response = await fetch(`${url}${endpoint}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
      });
      const responseTime = Date.now() - startTime;
      const data: UpstashResponseData = await response.json().catch(() => ({}));
      if (guardsRedis) {
        const failure = classifyUpstashFailure({
          status: response.status,
          message: typeof data?.error === "string" ? data.error : undefined,
        });
        if (failure) {
          redisBreaker().recordFailure(failure);
          if (failure === "quota") {
            // Quota exhaustion is degraded service until the monthly reset,
            // not a broken integration: report it without failing the check.
            return {
              service,
              status: "ok",
              message: "Degraded: Upstash quota exhausted until the monthly reset",
              responseTime,
              skipped: true,
            };
          }
        } else {
          redisBreaker().recordSuccess();
        }
      }
      const validation = validateFn(data, response);
      // The parsed service payload stays in this frame only. It is fed to
      // the validator and then dropped: a health endpoint must not echo
      // service response content, host or token, even behind the token gate.
      return {
        service,
        status: validation.ok ? "ok" : "error",
        message: validation.message,
        responseTime,
      };
    } catch (error) {
      if (guardsRedis) {
        redisBreaker().recordFailure(classifyUpstashFailure({ error }) ?? "unavailable");
      }
      // A fixed message, not error.message. The canonical fetch failure
      // today is a generic "fetch failed" with the host in error.cause,
      // which this code never serializes — but the fixed message pins the
      // contract so a future change that starts serializing cause, or a
      // provider that embeds the target URL in the message, cannot put an
      // instance host in the response body. The full error goes to the
      // log, so ops loses nothing.
      logger.error("Cache service check failed", {
        service,
        error: error instanceof Error ? error.message : String(error),
      });
      return {
        service,
        status: "error",
        message: "Connection/check failed",
      };
    }
  };

  const results = await Promise.all([
    checkService(
      "Redis",
      getSecret("UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_URL"),
      getSecret("UPSTASH_REDIS_REST_TOKEN", "UPSTASH_REDIS_TOKEN"),
      "/ping",
      (data) => ({
        ok: data.result === "PONG",
        message: data.result === "PONG" ? "PING successful" : "Unexpected response",
      }),
    ),
    checkService(
      "Vector",
      getSecret("UPSTASH_VECTOR_REST_URL", "UPSTASH_VECTOR_URL"),
      getSecret("UPSTASH_VECTOR_REST_TOKEN", "UPSTASH_VECTOR_TOKEN"),
      "/info",
      (data, res) => ({
        ok: res.ok && !!data.result,
        message: res.ok ? `Vector DB ready (${vectorCountOf(data) || 0} vectors)` : "Failed",
      }),
    ),
    checkService(
      "QStash",
      getSecret("QSTASH_URL", "QSTASH_REST_URL"),
      getSecret("QSTASH_TOKEN", "QSTASH_REST_TOKEN"),
      "/v2/schedules",
      (data, res) => ({
        ok: res.ok,
        message: res.ok ? `QStash accessible (${data.length || 0} schedules)` : "Failed",
      }),
    ),
    checkService(
      "Search",
      getSecret("UPSTASH_SEARCH_REST_URL", "UPSTASH_SEARCH_URL"),
      getSecret("UPSTASH_SEARCH_REST_TOKEN", "UPSTASH_SEARCH_TOKEN"),
      "/info",
      (data, res) => ({
        ok: res.ok && !!data.result,
        message: res.ok ? `Search ready (${vectorCountOf(data) || 0} vectors)` : "Failed",
      }),
    ),
  ]);

  const configured = results.filter((r) => !r.skipped);
  const skipped = results.filter((r) => r.skipped);
  const responseTimes = configured.filter((r) => r.responseTime).map((r) => r.responseTime!);
  const avgResponseTime = responseTimes.length > 0
    ? Math.round(
      responseTimes.reduce((a, b) => a + b, 0) / responseTimes.length,
    )
    : 0;

  return {
    success: configured.every((r) => r.status === "ok"),
    summary: {
      total: results.length,
      healthy: configured.filter((r) => r.status === "ok").length,
      unhealthy: configured.filter((r) => r.status === "error").length,
      skipped: skipped.length,
      avgResponseTime,
    },
    results,
  };
}

// =============================================================================
// GET Handler (Health Checks)
// =============================================================================

export async function handleGetRequest(ctx: HandlerContext): Promise<Response> {
  const { request } = ctx;
  // Secrets are read with the service client: this route is unauthenticated,
  // and the privilege-lockdown migration revoked `get_secret_audited` from
  // client roles. Reading it with the caller's client would fail after the
  // migration lands and blind the probe.
  const secretsClient = getSupabaseClient();
  const url = new URL(request.url || "http://localhost");
  const checkType = url.searchParams.get("check") || "ping";

  // `ping` stays public — external monitors probe it. The diagnostic checks
  // read Vault secrets and return operational detail (service inventory,
  // live counters), so they require the internal service token: fail-closed
  // and constant-time, same posture as the job-worker's internal endpoint.
  if (checkType !== "ping") {
    const auth = await requireInternalToken(request);
    if (!auth.ok) {
      return buildErrorResponse(
        new AppError(auth.message, auth.code, auth.status),
        ctx.corsHeaders,
        { version: CONFIG.version },
      );
    }
  }

  // Get Redis credentials. The IP is derived via the edge-aware helper, not
  // the raw X-Forwarded-For header: this route is unauthenticated, and
  // `get_secret_audited` records this metadata, so a spoofable header would
  // let an anonymous caller forge or bury secret-access audit entries.
  const requestMetadata = {
    ip_address: getClientIp(request),
    user_agent: request.headers.get("user-agent") || "unknown",
    request_id: request.headers.get("x-request-id") || "unknown",
  };

  // Quick ping (no credentials needed for basic status)
  if (checkType === "ping") {
    return ok({
      success: true,
      status: redisBreaker().isDegraded() ? "degraded" : "healthy",
      version: CONFIG.version,
      circuitBreaker: getBreakerState(),
      timestamp: new Date().toISOString(),
    }, ctx);
  }

  // All Upstash services check
  if (checkType === "services") {
    const servicesHealth = await checkUpstashServices(secretsClient);
    logger.info("Upstash services check completed", servicesHealth.summary);
    return ok({
      ...servicesHealth,
      version: CONFIG.version,
      timestamp: new Date().toISOString(),
    }, ctx);
  }

  // Detailed Redis health check, from cached state where possible.
  //
  // 1. A sample younger than HEALTH_SAMPLE_TTL_MS is returned as it is.
  // 2. While the breaker is skipping Upstash, report degraded and make no call.
  // 3. Otherwise take one live sample and cache it.
  if (healthSample && Date.now() - healthSample.takenAt < HEALTH_SAMPLE_TTL_MS) {
    return ok({
      ...healthSample.result,
      cached: true,
      sampleAgeSeconds: Math.round((Date.now() - healthSample.takenAt) / 1000),
      version: CONFIG.version,
      timestamp: new Date().toISOString(),
    }, ctx);
  }
  if (redisBreaker().wouldSkip()) {
    const snapshot = redisBreaker().snapshot();
    return ok({
      status: "degraded",
      redis: "skipped",
      reason: `Upstash is being skipped (circuit ${snapshot.state}, last failure: ${
        snapshot.lastFailureKind ?? "unknown"
      }); the stack is running without it and retries after the cool-down`,
      circuitBreaker: snapshot.state,
      retryAfterSeconds: redisBreaker().retryAfterSeconds(),
      version: CONFIG.version,
      timestamp: new Date().toISOString(),
    }, ctx);
  }
  const [urlResult, tokenResult] = await Promise.all([
    secretsClient.rpc("get_secret_audited", {
      secret_name: "UPSTASH_REDIS_REST_URL",
      requesting_user_id: null,
      request_metadata: requestMetadata,
    }),
    secretsClient.rpc("get_secret_audited", {
      secret_name: "UPSTASH_REDIS_REST_TOKEN",
      requesting_user_id: null,
      request_metadata: requestMetadata,
    }),
  ]);

  if (
    urlResult.error || tokenResult.error || !urlResult.data || !tokenResult.data
  ) {
    // There is no Redis to report on. The Vault's copies of these secrets
    // cannot always be read -- the database was reinitialised at one
    // point -- and the values the environment carries are the templates'
    // placeholders. "Unhealthy" is a claim about the estate's health that
    // is not true, so this says what is actually the case.
    return ok({
      status: "not_configured",
      error: "Redis is not configured for this estate",
      reason: "the credentials could not be read",
      version: CONFIG.version,
      timestamp: new Date().toISOString(),
    }, ctx);
  }

  if (!isConfigured(urlResult.data, tokenResult.data)) {
    return ok({
      status: "not_configured",
      error: "Redis is not configured for this estate",
      reason: notConfiguredReason(urlResult.data, tokenResult.data),
      version: CONFIG.version,
      timestamp: new Date().toISOString(),
    }, ctx);
  }

  const healthResult = await performDetailedHealthCheck(
    urlResult.data,
    tokenResult.data,
  );

  if (healthResult.checks.connectivity.status === "pass") {
    healthSample = { takenAt: Date.now(), result: healthResult };
  }
  logger.info("Cache health check completed", {
    status: healthResult.status,
    hitRate: healthResult.metrics.redis.hitRate,
    alerts: healthResult.alerts.length,
  });

  return ok({
    ...healthResult,
    version: CONFIG.version,
    timestamp: new Date().toISOString(),
  }, ctx);
}
