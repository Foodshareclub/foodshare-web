/**
 * Alert checks are a service operation.
 *
 * `GET /` and `POST /` run six system checks, write alert history and can page
 * Slack. Only `/health` is public. The Sentry and Xcode webhooks keep their
 * own signature checks and are not covered by this test.
 */

import { assertEquals, assertRejects } from "@std/assert";
import { ForbiddenError } from "../_shared/errors.ts";
import { createRouteHandlers } from "../api-v1-alerts/lib/handlers.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

const healthCheck =
  (() => Promise.resolve(new Response("healthy", { status: 200 }))) as unknown as Parameters<
    typeof createRouteHandlers
  >[0];

const { handleGet, handlePost } = createRouteHandlers(healthCheck);

function context(path: string, method: string): HandlerContext {
  return {
    request: new Request(`https://api.example.test${path}`, { method }),
    corsHeaders: {},
    ctx: { requestId: "test-request" },
    body: {},
  } as unknown as HandlerContext;
}

Deno.test("alerts: anonymous GET check run is rejected", async () => {
  await assertRejects(() => handleGet(context("/", "GET")), ForbiddenError);
});

Deno.test("alerts: anonymous forced POST check run is rejected", async () => {
  await assertRejects(() => handlePost(context("/", "POST")), ForbiddenError);
});

Deno.test("alerts: health remains public", async () => {
  const response = await handleGet(context("/health", "GET"));
  assertEquals(response.status, 200);
});
