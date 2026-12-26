/**
 * Edge Envelope Contract Tests (t_0eaf13ba)
 *
 * Pins the exact JSON shape every edge function emits, as consumed by the
 * web client (foodshare-web src/lib/api/client.ts + src/lib/api/types.ts)
 * and the app transport (foodshare-app EdgeFunctionResponse.swift /
 * EdgeEnvelopeProbe). The canonical fixtures here were generated from the
 * real builders (buildSuccessResponse / buildErrorResponse / paginated) —
 * if a key is added, removed, or renamed on the producer side, this file
 * fails, and the mirrored fixtures in the web and app contract tests are
 * the other half of the same pin.
 *
 * Pinned contract:
 *   success:  { success: true, data, meta: { requestId, timestamp, responseTime [, version, cacheTTL] } [, pagination] [, uiHints] }
 *   error:    { success: false, error: { code, message [, details, retryable] }, meta: { requestId, timestamp, responseTime [, version] } }
 *   204:      no body at all — consumers must not expect an envelope
 */

import { assertEquals } from "@std/assert";
import { buildErrorResponse, buildSuccessResponse } from "../_shared/response-adapter.ts";
import { ValidationError } from "../_shared/errors.ts";
import { created, noContent, ok, paginated } from "../_shared/handler/responses.ts";
import type { HandlerContext } from "../_shared/handler/types.ts";

const cors = { "Access-Control-Allow-Origin": "*" };

const sortedKeys = (value: Record<string, unknown>): string[] => Object.keys(value).sort();

// =============================================================================
// Success envelope
// =============================================================================

Deno.test("EdgeEnvelope - success body has exactly {success, data, meta}", async () => {
  const response = buildSuccessResponse({ id: 41 }, cors);
  const body = await response.json();

  assertEquals(sortedKeys(body), ["data", "meta", "success"]);
  assertEquals(body.success, true);
  assertEquals(typeof body.success, "boolean");
});

Deno.test("EdgeEnvelope - success meta has exactly {requestId, timestamp, responseTime}", async () => {
  const response = buildSuccessResponse({ id: 41 }, cors);
  const body = await response.json();

  assertEquals(sortedKeys(body.meta), ["requestId", "responseTime", "timestamp"]);
  assertEquals(typeof body.meta.requestId, "string");
  assertEquals(typeof body.meta.timestamp, "string");
  // ISO-8601, parseable by every consumer (Swift Date, JS Date).
  assertEquals(Number.isNaN(Date.parse(body.meta.timestamp)), false);
  assertEquals(typeof body.meta.responseTime, "number");
});

Deno.test("EdgeEnvelope - version and cacheTTL extend meta only when provided", async () => {
  const response = buildSuccessResponse({ id: 41 }, cors, {
    version: "1",
    cacheTTL: 300,
  });
  const body = await response.json();

  assertEquals(sortedKeys(body.meta), [
    "cacheTTL",
    "requestId",
    "responseTime",
    "timestamp",
    "version",
  ]);
  assertEquals(body.meta.version, "1");
  assertEquals(body.meta.cacheTTL, 300);
});

Deno.test("EdgeEnvelope - data round-trips verbatim (objects, arrays, scalars)", async () => {
  for (const data of [{ id: 41, title: "Leftover pasta" }, [1, 2, 3], "text", 7, true]) {
    const response = buildSuccessResponse(data, cors);
    const body = await response.json();
    assertEquals(body.data, data);
  }
});

// =============================================================================
// Error envelope
// =============================================================================

Deno.test("EdgeEnvelope - error body has exactly {success, error, meta} and no data", async () => {
  const response = buildErrorResponse(
    new ValidationError("Invalid input", { field: "email" }),
    cors,
  );
  const body = await response.json();

  assertEquals(sortedKeys(body), ["error", "meta", "success"]);
  assertEquals(body.success, false);
  assertEquals("data" in body, false);
});

Deno.test("EdgeEnvelope - error object carries string code + message", async () => {
  const response = buildErrorResponse(
    new ValidationError("Invalid input", { field: "email" }),
    cors,
  );
  const body = await response.json();

  assertEquals(typeof body.error.code, "string");
  assertEquals(typeof body.error.message, "string");
  assertEquals(body.error.code, "VALIDATION_ERROR");
  // details/retryable are the only permitted extensions.
  for (const key of sortedKeys(body.error)) {
    assertEquals(
      ["code", "details", "message", "retryable"].includes(key),
      true,
      `unexpected error key: ${key}`,
    );
  }
});

Deno.test("EdgeEnvelope - error meta has exactly {requestId, timestamp, responseTime}", async () => {
  const response = buildErrorResponse(new ValidationError("Bad input"), cors);
  const body = await response.json();

  assertEquals(sortedKeys(body.meta), ["requestId", "responseTime", "timestamp"]);
});

// =============================================================================
// Pagination envelope
// =============================================================================

Deno.test("EdgeEnvelope - paginated adds pagination {offset, limit, total, hasMore[, nextOffset]}", async () => {
  const ctx = {
    request: new Request("https://example.com/api/test"),
    corsHeaders: cors,
  } as unknown as HandlerContext;
  const response = paginated([{ id: 1 }, { id: 2 }], ctx, {
    offset: 0,
    limit: 10,
    total: 50,
  });
  const body = await response.json();

  assertEquals(Array.isArray(body.data), true);
  assertEquals(body.pagination.offset, 0);
  assertEquals(body.pagination.limit, 10);
  assertEquals(body.pagination.total, 50);
  assertEquals(body.pagination.hasMore, true);
  for (const key of sortedKeys(body.pagination)) {
    assertEquals(
      ["hasMore", "limit", "nextCursor", "nextOffset", "offset", "total"].includes(key),
      true,
      `unexpected pagination key: ${key}`,
    );
  }
});

// =============================================================================
// 204 No Content — the envelope-absent contract
// =============================================================================

Deno.test("EdgeEnvelope - 204 carries no body (consumers must not require an envelope)", () => {
  const ctx = { corsHeaders: cors } as unknown as HandlerContext;
  const response = noContent(ctx);

  assertEquals(response.status, 204);
  assertEquals(response.body, null);
});

Deno.test("EdgeEnvelope - helper shortcuts keep the envelope shape", async () => {
  const ctx = {
    request: new Request("https://example.com/api/test"),
    corsHeaders: cors,
  } as unknown as HandlerContext;

  const okBody = await ok({ id: 1 }, ctx).json();
  assertEquals(sortedKeys(okBody), ["data", "meta", "success"]);

  const createdBody = await created({ id: 2 }, ctx).json();
  assertEquals(sortedKeys(createdBody), ["data", "meta", "success"]);
});

// =============================================================================
// Header contract consumers rely on
// =============================================================================

Deno.test("EdgeEnvelope - JSON content type on every enveloped response", () => {
  assertEquals(
    buildSuccessResponse({ id: 1 }, cors).headers.get("Content-Type"),
    "application/json",
  );
  assertEquals(
    buildErrorResponse(new ValidationError("Bad"), cors).headers.get("Content-Type"),
    "application/json",
  );
});
