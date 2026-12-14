/**
 * Platform activity metrics are not public.
 *
 * The admin dashboard authenticates with a user JWT and is checked against the
 * admin role. A scraper authenticates with a cron or service credential. An
 * anonymous request must get a 403 before any metrics query runs.
 */

import { assertRejects } from "@std/assert";
import { ForbiddenError } from "../_shared/errors.ts";
import { handleGetMetrics } from "../api-v1-metrics/lib/handlers/get-metrics.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

function context(): HandlerContext {
  return {
    request: new Request("https://api.example.test/metrics?format=json"),
    corsHeaders: {},
    userId: null,
    query: { format: "json" },
    ctx: { requestId: "test-request" },
  } as unknown as HandlerContext;
}

Deno.test("metrics: anonymous reads are rejected", async () => {
  const healthCheck = (() => Promise.resolve(new Response("healthy"))) as unknown as Parameters<
    typeof handleGetMetrics
  >[1];

  await assertRejects(
    () => handleGetMetrics(context(), healthCheck),
    ForbiddenError,
  );
});
