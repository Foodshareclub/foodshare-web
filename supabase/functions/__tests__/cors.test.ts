/**
 * CORS contract tests.
 *
 * The web app calls the API cross-origin, so a response header is invisible to
 * browser JavaScript unless it is listed in `Access-Control-Expose-Headers`.
 * These tests pin the readable-header contract, including the `ETag` validator
 * that conditional revalidation depends on.
 */

import { assertEquals } from "@std/assert";
import {
  CORS_EXPOSED_HEADERS,
  DEFAULT_ALLOWED_ORIGINS,
  getCorsHeaders,
  handleCorsPreflight,
} from "../_shared/cors.ts";

const WEB_ORIGIN = "https://foodshare.club";

function requestWithOrigin(origin?: string): Request {
  return new Request("https://api.foodshare.club/functions/v1/api-v1-products", {
    headers: origin ? { origin } : undefined,
  });
}

function exposedNames(headers: Record<string, string>): string[] {
  return headers["Access-Control-Expose-Headers"]
    .toLowerCase()
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

Deno.test("CORS - exposes the ETag validator and versioning headers to browsers", () => {
  const headers = getCorsHeaders(requestWithOrigin(WEB_ORIGIN));
  const exposed = exposedNames(headers);

  for (
    const name of [
      "etag",
      "x-api-version",
      "deprecation",
      "sunset",
      "x-deprecation-warning",
      "link",
    ]
  ) {
    assertEquals(
      exposed.includes(name),
      true,
      `${name} must be readable by cross-origin JavaScript`,
    );
  }
});

Deno.test("CORS - keeps the operational headers readable", () => {
  const exposed = exposedNames(getCorsHeaders(requestWithOrigin(WEB_ORIGIN)));

  for (
    const name of [
      "x-request-id",
      "x-correlation-id",
      "x-response-time",
      "retry-after",
      "x-ratelimit-limit",
      "x-ratelimit-remaining",
      "x-ratelimit-reset",
    ]
  ) {
    assertEquals(exposed.includes(name), true, `${name} must stay readable`);
  }
});

Deno.test("CORS - native (null) origin uses the same exposed-header contract", () => {
  const native = getCorsHeaders(requestWithOrigin());
  assertEquals(native["Access-Control-Expose-Headers"], CORS_EXPOSED_HEADERS);
  assertEquals(
    native["Access-Control-Expose-Headers"],
    getCorsHeaders(requestWithOrigin(WEB_ORIGIN))["Access-Control-Expose-Headers"],
  );
});

Deno.test("CORS - preflight carries the exposed-header contract", () => {
  const response = handleCorsPreflight(requestWithOrigin(WEB_ORIGIN));
  assertEquals(response.status, 204);
  assertEquals(
    response.headers.get("Access-Control-Expose-Headers"),
    CORS_EXPOSED_HEADERS,
  );
  assertEquals(
    response.headers.get("Access-Control-Allow-Methods"),
    "GET, POST, PUT, DELETE, OPTIONS",
  );
});

Deno.test("CORS - a disallowed origin is not reflected", () => {
  const headers = getCorsHeaders(requestWithOrigin("https://evil.example"));
  assertEquals(headers["Access-Control-Allow-Origin"], DEFAULT_ALLOWED_ORIGINS[0]);
});
