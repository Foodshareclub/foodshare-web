/**
 * GET /api-v1-metrics?format=json must read request counts and error rates
 * from the live `public.get_error_rate` RPC.
 *
 * The old path asked PostgREST for the `metrics` schema (not exposed in prod:
 * PGRST106), then fell back to `public.get_request_count` (does not exist:
 * PGRST202). Both failed, so the endpoint published requestMetricsAvailable
 * false with null request/error windows while get_error_rate had live data.
 */
import { assertEquals } from "@std/assert";
import { handleGetMetrics } from "../api-v1-metrics/lib/handlers/get-metrics.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

const WINDOWS: Record<number, {
  total_requests: number;
  error_count: number;
  error_rate: number;
}> = {
  5: { total_requests: 250, error_count: 3, error_rate: 1.2 },
  60: { total_requests: 1000, error_count: 6, error_rate: 0.6 },
  1440: { total_requests: 5700, error_count: 433, error_rate: 7.59 },
};

function liveSourceClient() {
  const stats = { errorRateRpcCalls: 0, requestCountRpcCalls: 0, deadSchemaCalls: 0 };
  const rpc = (name: string, params?: Record<string, unknown>) => {
    if (name === "get_error_rate") {
      stats.errorRateRpcCalls += 1;
      const minutes = Number(params?.p_minutes);
      return Promise.resolve({ data: [WINDOWS[minutes]], error: null });
    }
    if (name === "get_request_count") {
      stats.requestCountRpcCalls += 1;
      return Promise.resolve({
        data: null,
        error: {
          code: "PGRST202",
          message:
            "Could not find the function public.get_request_count(p_minutes) in the schema cache",
        },
      });
    }
    if (name === "get_web_vitals_summary") {
      return Promise.resolve({ data: [], error: null });
    }
    return Promise.resolve({ data: null, error: { message: `unexpected rpc ${name}` } });
  };

  const profiles = {
    select: () => profiles,
    gte: () => Promise.resolve({ count: 7, error: null }),
  };
  const metricsSchema = {
    from: (_table: string) => {
      stats.deadSchemaCalls += 1;
      return {
        select: () => ({
          gte: () =>
            Promise.resolve({
              count: null,
              error: { code: "PGRST106", message: "Invalid schema: metrics" },
            }),
        }),
      };
    },
  };

  return {
    client: {
      rpc,
      from: (table: string) => {
        if (table === "profiles") return profiles;
        throw new Error(`unexpected table ${table}`);
      },
      schema: (name: string) => {
        if (name === "metrics") return metricsSchema;
        throw new Error(`unexpected schema ${name}`);
      },
    } as unknown as HandlerContext["supabase"],
    stats,
  };
}

function context(supabase: HandlerContext["supabase"]): HandlerContext {
  return {
    request: new Request("https://api.foodshare.club/functions/v1/api-v1-metrics?format=json", {
      headers: { "x-cron-secret": "test-cron-secret" },
    }),
    corsHeaders: {},
    userId: null,
    query: { format: "json" },
    ctx: { requestId: "metrics-live-source-test" },
    supabase,
  } as unknown as HandlerContext;
}

Deno.test("GET /api-v1-metrics?format=json returns live request and error metrics", async () => {
  const previous = Deno.env.get("CRON_SECRET");
  Deno.env.set("CRON_SECRET", "test-cron-secret");
  try {
    const healthCheck = (() => Promise.resolve(new Response("healthy"))) as unknown as Parameters<
      typeof handleGetMetrics
    >[1];
    const { client, stats } = liveSourceClient();
    const response = await handleGetMetrics(context(client), healthCheck);
    assertEquals(response.status, 200);
    const body = await response.json();
    assertEquals(body.success, true);
    assertEquals(body.data.requestMetricsAvailable, true);
    assertEquals(body.data.errorRate, {
      last5Min: 1.2,
      last1Hour: 0.6,
      last24Hours: 7.59,
    });
    assertEquals(body.data.requestCount, {
      last5Min: 250,
      last1Hour: 1000,
      last24Hours: 5700,
    });
    assertEquals(body.data.activeUsers, {
      last5Min: 7,
      last1Hour: 7,
      last24Hours: 7,
    });
    assertEquals(stats.errorRateRpcCalls, 3);
    assertEquals(stats.deadSchemaCalls, 0);
    assertEquals(stats.requestCountRpcCalls, 0);
  } finally {
    if (previous === undefined) Deno.env.delete("CRON_SECRET");
    else Deno.env.set("CRON_SECRET", previous);
  }
});
