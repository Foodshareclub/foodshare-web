/**
 * Health Route Handlers (GET quick/full/metrics, POST fleet checks)
 *
 * Extracted from `api-v1-health/index.ts` — no logic changes.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { getAllCircuitStatuses } from "../../_shared/circuit-breaker.ts";
import { AppError } from "../../_shared/errors.ts";
import { getErrorStats } from "../../_shared/error-tracking.ts";
import {
  FunctionHealthResult,
  getHealthService,
  HEALTH_VERSION,
} from "../../_shared/health/index.ts";
import { getHealthMetrics } from "../../_shared/performance.ts";
import { parseRoute } from "../../_shared/routing.ts";
import { requireServiceAuth } from "../../_shared/service-auth.ts";
import { SERVICE } from "./config.ts";
import { handleMetrics } from "./metrics.ts";

export async function handleGet(ctx: HandlerContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const route = parseRoute(url, ctx.request.method, SERVICE);

  // GET /metrics -- observability data (from health-advanced). Memory,
  // error text and circuit-breaker state are internal, so require a service
  // credential. The liveness and readiness probes stay public.
  if (route.resource === "metrics") {
    requireServiceAuth(ctx.request);
    return await handleMetrics(ctx);
  }

  // The deep snapshot carries the same internal state as /metrics. `?full=true`
  // belongs to the root probe only: `/ready?full=true` is still a readiness
  // probe and must not turn into a protected deep read.
  const isFull = route.resource === "full" ||
    (route.resource === "" && url.searchParams.get("full") === "true");
  if (isFull) requireServiceAuth(ctx.request);

  const service = getHealthService();

  // GET /ready -- readiness probe. Liveness at `/` stays 200 while the
  // process can answer; readiness is 503 until PostgreSQL is reachable, so a
  // deploy gate or load balancer does not send traffic to an instance that
  // cannot serve it. A slow-but-reachable database stays ready.
  //
  // Match the terminal segment as well as the parsed route: depending on the
  // gateway, `pathname` can still carry `/functions/v1/api-v1-health`, and a
  // readiness check that silently falls through to liveness would never fail.
  const terminalSegment = url.pathname.replace(/\/+$/, "").split("/").pop();
  if (route.resource === "ready" || terminalSegment === "ready") {
    const result = await service.checkQuickHealth();
    const ready = result.database !== "unhealthy";
    const response = ok({ ...result, ready }, ctx, {
      status: ready ? 200 : 503,
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  // GET /full or GET /?full=true -- full health + observability merged
  if (isFull) {
    const [fullHealth, metricsResponse] = await Promise.all([
      service.checkFullHealth(),
      (async () => {
        const healthMetrics = getHealthMetrics();
        const errorStats = getErrorStats();
        const circuitBreakers = getAllCircuitStatuses();
        return { healthMetrics, errorStats, circuitBreakers };
      })(),
    ]);

    const httpStatus = fullHealth.status === "unhealthy" ? 503 : 200;

    return ok(
      {
        ...fullHealth,
        system: {
          uptime: metricsResponse.healthMetrics.uptime,
          memory: metricsResponse.healthMetrics.memory,
        },
        performance: {
          recentMetrics: metricsResponse.healthMetrics.recentMetrics,
          slowQueries: metricsResponse.healthMetrics.slowQueries,
        },
        errors: {
          total: metricsResponse.errorStats.total,
          bySeverity: metricsResponse.errorStats.bySeverity,
          topErrors: metricsResponse.errorStats.topErrors.slice(0, 5),
        },
        circuitBreakersDetailed: Object.entries(metricsResponse.circuitBreakers)
          .map((
            [name, cb],
          ) => ({
            name,
            state: cb.state,
            failures: cb.failures,
            totalRequests: cb.totalRequests,
            totalFailures: cb.totalFailures,
          })),
      },
      ctx,
      { status: httpStatus },
    );
  }

  // GET / -- quick health (DB ping)
  // Always returns 200: this is a liveness check, not a DB readiness gate.
  // Use GET /?full=true for deep health including DB.
  const result = await service.checkQuickHealth();
  return ok(result, ctx, { status: 200, cacheTTL: 10 });
}

export async function handlePost(ctx: HandlerContext): Promise<Response> {
  // Fleet checks call every function; a public caller could use this as a
  // request amplifier. Only a cron or service credential may start one.
  requireServiceAuth(ctx.request);

  const url = new URL(ctx.request.url);
  const route = parseRoute(url, ctx.request.method, SERVICE);
  const service = getHealthService();

  // POST /functions/:name -- check single function
  if (route.resource === "functions" && route.subPath) {
    const functionName = route.subPath;
    const result = await service.checkSingleFunction(functionName);

    if ("error" in result && !("status" in result)) {
      throw new AppError(
        (result as { error: string }).error || "Function not found",
        "NOT_FOUND",
        404,
      );
    }

    const healthResult = result as FunctionHealthResult;
    const httpStatus = healthResult.status === "healthy"
      ? 200
      : healthResult.status === "degraded"
      ? 200
      : 503;
    return ok(result, ctx, { status: httpStatus });
  }

  // POST /functions -- check all functions
  if (route.resource === "functions" || route.segments.length === 0) {
    const quick = url.searchParams.get("quick") === "true";
    const result = await service.checkAllFunctions(quick);
    const httpStatus = result.status === "healthy" ? 200 : result.status === "degraded" ? 200 : 503;
    return ok(result, ctx, { status: httpStatus });
  }

  // 404
  throw new AppError("Not found", "NOT_FOUND", 404, {
    details: {
      version: HEALTH_VERSION,
      availableEndpoints: [
        "GET  /                   Quick health (DB ping)",
        "GET  /ready              Readiness (503 when the database is unreachable)",
        "GET  /?full=true         Full health + observability",
        "GET  /full               Alias for /?full=true",
        "GET  /metrics            System metrics & observability",
        "POST /functions          Check all edge functions",
        "POST /functions?quick=true  Quick fleet check",
        "POST /functions/:name    Check single edge function",
      ],
    },
  });
}
