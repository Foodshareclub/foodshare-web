/**
 * Edge Envelope Contract Tests (t_0eaf13ba)
 *
 * Consumer-side pin of the edge function envelope, mirrored from the backend
 * producer contract (foodshare-backend supabase/functions/__tests__/
 * edge-envelope-contract.test.ts). The fixtures below were generated from
 * the real backend builders (buildSuccessResponse / buildErrorResponse) —
 * a producer-side key change breaks the backend contract test; a consumer
 * drift (type, zod schema, or apiCall interpretation) breaks this file.
 *
 * Pinned shapes:
 *   success: { success: true, data, meta: { requestId, timestamp, responseTime [, version] } }
 *   error:   { success: false, error: { code, message [, details, retryable] }, meta }
 *   204:     no body — apiCall must return success without data
 */

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { z } from "zod";
import type { APIErrorResponse, APIPaginatedResponse, APISuccessResponse } from "@/lib/api/types";
import { apiErrorSchema, apiResponseSchema } from "@/lib/testing/contract-testing";

// =============================================================================
// Canonical fixtures — generated from the backend response-adapter builders.
// Each success/error fixture is annotated with its web response type, so the
// declaration itself is the type-level pin: producer key drift breaks
// `bun run type-check` (tsrs) on these annotations.
// =============================================================================

const successFixture: APISuccessResponse<{
  id: number;
  title: string;
  quantity: number;
}> = {
  success: true,
  data: { id: 41, title: "Leftover pasta", quantity: 2 },
  meta: {
    requestId: "16ff5ce3-5732-46bb-9541-df87c2a90489",
    timestamp: "2026-12-16T15:08:14.144Z",
    responseTime: 0,
    version: "1",
  },
};

const errorObjectFixture: APIErrorResponse = {
  success: false,
  error: {
    code: "VALIDATION_ERROR",
    message: "Invalid input",
    details: { field: "email" },
    retryable: false,
  },
  meta: {
    requestId: "8b98e332-0bc3-4430-a049-e09bed7bbe7b",
    timestamp: "2026-12-16T15:08:14.164Z",
    responseTime: 0,
  },
};

// Negative fixture: a bare-string error is NOT an APIErrorResponse — the web
// client must fall through to the HTTP-status mapping, never treat this as an
// envelope. Intentionally untyped.
const errorStringFixture = {
  success: false,
  error: "upstream timeout",
  meta: {
    requestId: "req-str-1",
    timestamp: "2026-12-16T00:00:00.000Z",
    responseTime: 3,
  },
};

const paginatedFixture: APIPaginatedResponse<{ id: number }> = {
  success: true,
  data: [{ id: 1 }, { id: 2 }],
  meta: {
    requestId: "req-page-1",
    timestamp: "2026-12-16T00:00:00.000Z",
    responseTime: 5,
  },
  pagination: { offset: 0, limit: 10, total: 50, hasMore: true, nextOffset: 10 },
};

// =============================================================================
// Type-level pin (checked by `bun run type-check` via the fixture annotations
// above; the runtime assertion below keeps the fixtures honest at execution)
// =============================================================================

test("fixtures satisfy the web response types", () => {
  expect(successFixture.success).toBe(true);
  expect(errorObjectFixture.success).toBe(false);
  expect(paginatedFixture.pagination.total).toBe(50);
});

// =============================================================================
// Zod schema pin (src/lib/testing/contract-testing)
// =============================================================================

describe("edge envelope against the shared zod schemas", () => {
  test("success fixture parses (unknown extra keys are tolerated)", () => {
    const schema = apiResponseSchema(z.unknown());
    expect(schema.safeParse(successFixture).success).toBe(true);
    expect(schema.safeParse(paginatedFixture).success).toBe(true);
  });

  test("error fixture parses", () => {
    expect(apiErrorSchema.safeParse(errorObjectFixture).success).toBe(true);
  });

  test("a bare-string error is NOT a schema-valid error envelope", () => {
    // The web client only treats object-shaped errors as envelopes; a string
    // error falls through to the HTTP-status mapping. Pin that separation.
    expect(apiErrorSchema.safeParse(errorStringFixture).success).toBe(false);
  });
});

// =============================================================================
// apiCall behavior pin against the canonical shapes
// =============================================================================

let accessToken: string | undefined;
const createClient = mock(async () => ({
  auth: {
    getSession: async () => ({
      data: { session: accessToken ? { access_token: accessToken } : null },
    }),
  },
}));
mock.module("@/lib/supabase/server", () => ({ createClient }));

const { apiCall } = await import("@/lib/api/client");
const originalFetch = globalThis.fetch;
const fetchMock = Object.assign(
  mock<(input: string | URL | Request, init?: BunFetchRequestInit) => Promise<Response>>(),
  { preconnect: () => {} },
);

function respond(body: unknown, status = 200) {
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

beforeEach(() => {
  accessToken = "test-user-token";
  createClient.mockClear();
  fetchMock.mockReset();
  globalThis.fetch = fetchMock;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  mock.restore();
});

describe("apiCall interpretation of the canonical envelope", () => {
  test("success envelope yields success + data", async () => {
    respond(successFixture);
    const result = await apiCall<typeof successFixture.data>("api-v1-products", {
      method: "GET",
    });
    expect(result).toEqual({ success: true, data: successFixture.data });
  });

  test("paginated success envelope yields the data array", async () => {
    respond(paginatedFixture);
    const result = await apiCall<{ id: number }[]>("api-v1-products", {
      method: "GET",
    });
    expect(result).toEqual({ success: true, data: paginatedFixture.data });
  });

  test("error envelope maps the backend code and keeps details", async () => {
    respond(errorObjectFixture, 400);
    const result = await apiCall("api-v1-products", { method: "POST", body: {} });
    expect(result).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Invalid input" },
    });
  });

  test("bare-string error on a non-2xx falls back to the HTTP status mapping", async () => {
    respond(errorStringFixture, 502);
    const result = await apiCall("api-v1-products", { method: "GET" });
    expect(result).toMatchObject({
      success: false,
      error: { code: "SERVICE_UNAVAILABLE" },
    });
  });

  test("204 No Content is success without an envelope", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const result = await apiCall("api-v1-products", { method: "DELETE" });
    expect(result.success).toBe(true);
  });
});
