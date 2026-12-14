/**
 * The health function has a small public surface on purpose: liveness (`/`)
 * and readiness (`/ready`). The deep snapshot, metrics and fleet checks expose
 * internal state and can fan out requests, so they require a service
 * credential. These tests pin that boundary.
 */

import { assertRejects } from "@std/assert";
import { ForbiddenError } from "../_shared/errors.ts";
import { handleGet, handlePost } from "../api-v1-health/lib/handlers.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

function context(path: string, method: "GET" | "POST"): HandlerContext {
  return {
    request: new Request(`https://api.example.test${path}`, { method }),
    corsHeaders: {},
    ctx: { requestId: "test-request" },
    body: {},
  } as unknown as HandlerContext;
}

Deno.test("health: the full snapshot requires service auth", async () => {
  await assertRejects(() => handleGet(context("/?full=true", "GET")), ForbiddenError);
  await assertRejects(() => handleGet(context("/full", "GET")), ForbiddenError);
});

Deno.test("health: metrics require service auth", async () => {
  await assertRejects(() => handleGet(context("/metrics", "GET")), ForbiddenError);
});

Deno.test("health: fleet checks require service auth", async () => {
  await assertRejects(() => handlePost(context("/functions", "POST")), ForbiddenError);
  await assertRejects(() => handlePost(context("/functions/api-v1-auth", "POST")), ForbiddenError);
});
