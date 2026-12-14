/**
 * Geocoding writes are service operations.
 *
 * These tests pin the gate: an anonymous request must not reach a handler that
 * can move a listing, rewrite a profile's address, or drain the geocode queue.
 * `signup-location` is the one POST route that authenticates differently (a
 * signed webhook), and it is covered by its own tests.
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import { AppError, ForbiddenError } from "../_shared/errors.ts";
import { handleGet, handlePost } from "../api-v1-geocoding/lib/handlers.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

function context(path: string, method: "GET" | "POST"): HandlerContext {
  return {
    request: new Request(`https://api.example.test${path}`, { method }),
    corsHeaders: {},
    ctx: { requestId: "test-request" },
    body: {},
  } as unknown as HandlerContext;
}

Deno.test("geocoding: anonymous writes are rejected", async () => {
  for (const path of ["/address", "/post", "/post/batch", "/post/cleanup", "/geocode"]) {
    await assertRejects(() => handlePost(context(path, "POST")), ForbiddenError);
  }
});

Deno.test("geocoding: anonymous queue statistics are rejected", async () => {
  await assertRejects(() => handleGet(context("/post/stats", "GET")), ForbiddenError);
});

Deno.test("geocoding: an unknown write route keeps its 404", async () => {
  const error = await assertRejects(
    () => handlePost(context("/not-a-route", "POST")),
    AppError,
  );
  assertEquals((error as AppError).statusCode, 404);
});

Deno.test("geocoding: the signup hook does not ask for a service credential", async () => {
  // The hook authenticates with its signed webhook instead. An empty body is
  // enough here: the point is that the route is not behind the service gate.
  const response = await handlePost(context("/signup-location", "POST"));
  assert(response.status !== 403);
});
