/**
 * Geocoding writes are service operations.
 *
 * These tests pin the gate: an anonymous request must not reach a handler that
 * can move a listing, rewrite a profile's address, or drain the geocode queue.
 */

import { assertEquals, assertRejects } from "@std/assert";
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

Deno.test("geocoding: the retired signup hook route is gone", async () => {
  for (const method of ["POST", "GET"] as const) {
    const call = method === "POST"
      ? () => handlePost(context("/signup-location", "POST"))
      : () => handleGet(context("/signup-location", "GET"));
    const error = await assertRejects(call, AppError);
    assertEquals((error as AppError).statusCode, 404);
  }
});

Deno.test("geocoding: health no longer advertises the retired signup hook", async () => {
  const response = await handleGet(context("/health", "GET"));
  assertEquals(response.status, 200);
  const body = await response.json();
  assertEquals(body.success, true);
  assertEquals(body.data.signupLocation, undefined);
  assertEquals(body.data.endpoints.includes("signup-location"), false);
});
