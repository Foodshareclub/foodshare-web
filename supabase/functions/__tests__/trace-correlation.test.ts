/**
 * Trace-id correlation tests (t_7e384950).
 *
 * Proves the web -> edge -> DB chain on the edge side:
 * 1. A W3C traceparent from a client (web format) is adopted verbatim by
 *    createContext — one trace id, not a regenerated one.
 * 2. The supabase-js client injects the request's trace context headers into
 *    every DB call (global.fetch wrapper), so PostgREST sees the trace id.
 * 3. recordApiRequest persists the trace id into the record_request RPC
 *    payload (metrics.api_requests.trace_id), and sends null with no context.
 */

import { assertEquals } from "@std/assert";
import { clearContext, createContext, getContext } from "../_shared/context.ts";
import { recordApiRequest } from "../_shared/metrics.ts";
import { trackRequest } from "../_shared/performance.ts";
import { getSupabaseClient, resetSupabaseClient } from "../_shared/supabase.ts";

Deno.env.set("SUPABASE_URL", "http://localhost:54321");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");

const TRACE_ID = "a1b2c3d4e5f60718293a4b5c6d7e8f90";
const SPAN_ID = "0123456789abcdef";
const WEB_TRACEPARENT = `00-${TRACE_ID}-${SPAN_ID}-01`;

interface CapturedCall {
  url: string;
  headers: Headers;
  body: string | null;
}

function stubFetch(captured: CapturedCall[]): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : input instanceof URL
      ? input.toString()
      : input.url;
    captured.push({
      url,
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? init.body : null,
    });
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

Deno.test("createContext adopts a web-format W3C traceparent verbatim", () => {
  clearContext();
  createContext(
    new Request("https://api.test/functions/v1/api-v1-products", {
      headers: { traceparent: WEB_TRACEPARENT, "x-correlation-id": "web-corr" },
    }),
    "api-v1-products",
  );
  const ctx = getContext();
  assertEquals(ctx?.traceId, TRACE_ID);
  assertEquals(ctx?.correlationId, "web-corr");
  // The propagated header keeps the same trace id.
  assertEquals(
    ctx?.spanId.length,
    16,
  );
});

Deno.test("createContext adopts an x-trace-id fallback carrier", () => {
  clearContext();
  createContext(
    new Request("https://api.test/x", { headers: { "x-trace-id": TRACE_ID } }),
    "test",
  );
  assertEquals(getContext()?.traceId, TRACE_ID);
});

Deno.test("createContext prefers a 32-hex x-correlation-id over traceparent", () => {
  // The web clients sign requests with their trace id in x-correlation-id;
  // it survives the Cloudflare edge even when traceparent is rewritten.
  clearContext();
  createContext(
    new Request("https://api.test/x", {
      headers: { "x-correlation-id": TRACE_ID, traceparent: WEB_TRACEPARENT },
    }),
    "test",
  );
  assertEquals(getContext()?.traceId, TRACE_ID);
});

Deno.test("createContext ignores non-hex correlation ids for trace adoption", () => {
  clearContext();
  createContext(
    new Request("https://api.test/x", {
      headers: {
        "x-correlation-id": "m1x2abc_def123",
        traceparent: WEB_TRACEPARENT,
      },
    }),
    "test",
  );
  assertEquals(getContext()?.traceId, TRACE_ID);
});

Deno.test("createContext prefers an intact traceparent over x-trace-id", () => {
  const other = "99887766554433221100ffeeddccbbaa";
  clearContext();
  createContext(
    new Request("https://api.test/x", {
      headers: { traceparent: WEB_TRACEPARENT, "x-trace-id": other },
    }),
    "test",
  );
  assertEquals(getContext()?.traceId, TRACE_ID);
});

Deno.test("createContext rejects malformed or zero x-trace-id carriers", () => {
  for (const bad of ["not-a-trace-id", "0".repeat(32), TRACE_ID.slice(0, 31)]) {
    clearContext();
    createContext(
      new Request("https://api.test/x", { headers: { "x-trace-id": bad } }),
      "test",
    );
    const traceId = getContext()?.traceId;
    assertEquals(traceId !== bad, true);
    assertEquals(/^[0-9a-f]{32}$/.test(traceId ?? ""), true);
  }
});

Deno.test("supabase-js client injects trace context headers into DB calls", async () => {
  clearContext();
  createContext(
    new Request("https://api.test/x", { headers: { traceparent: WEB_TRACEPARENT } }),
    "test",
  );
  resetSupabaseClient();
  const captured: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(captured);
  try {
    const client = getSupabaseClient();
    // "trace_probe" is not a real function; the generated types only allow
    // catalog names, so cast past them for this header-injection probe. Cast
    // the client instead of binding rpc: binding the generic signature makes
    // tsrs 7.1 hit TS2589 (excessively deep instantiation).
    const untyped = client as unknown as {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>;
    };
    await untyped.rpc("trace_probe", { p_x: 1 });
  } finally {
    globalThis.fetch = originalFetch;
    resetSupabaseClient();
  }
  assertEquals(captured.length, 1);
  const headers = captured[0].headers;
  // Same trace id as the request; the span id is the edge's own child span.
  const propagated = headers.get("traceparent") ?? "";
  assertEquals(propagated.startsWith(`00-${TRACE_ID}-`), true);
  assertEquals(headers.get("X-Trace-Id"), TRACE_ID);
  const traceIdHeader = headers.get("X-Request-Id");
  assertEquals(typeof traceIdHeader, "string");
});

Deno.test("supabase-js client sends no trace headers without request context", async () => {
  clearContext();
  resetSupabaseClient();
  const captured: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(captured);
  try {
    const client = getSupabaseClient();
    const untyped = client as unknown as {
      rpc: (fn: string, args: Record<string, unknown>) => Promise<unknown>;
    };
    await untyped.rpc("trace_probe", { p_x: 1 });
  } finally {
    globalThis.fetch = originalFetch;
    resetSupabaseClient();
  }
  assertEquals(captured.length, 1);
  assertEquals(captured[0].headers.get("traceparent"), null);
});

Deno.test("recordApiRequest persists the request trace id", async () => {
  clearContext();
  createContext(
    new Request("https://api.test/x", { headers: { traceparent: WEB_TRACEPARENT } }),
    "test",
  );
  resetSupabaseClient();
  const captured: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(captured);
  try {
    await recordApiRequest({
      endpoint: "/functions/v1/test",
      method: "GET",
      statusCode: 200,
      responseTimeMs: 12,
    });
  } finally {
    globalThis.fetch = originalFetch;
    resetSupabaseClient();
  }
  assertEquals(captured.length, 1);
  assertEquals(captured[0].url.includes("/rpc/record_request"), true);
  const body = JSON.parse(captured[0].body ?? "{}") as Record<string, unknown>;
  assertEquals(body.p_trace_id, TRACE_ID);
});

Deno.test("recordApiRequest sends null trace id without request context", async () => {
  clearContext();
  resetSupabaseClient();
  const captured: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(captured);
  try {
    await recordApiRequest({
      endpoint: "/functions/v1/test",
      method: "GET",
      statusCode: 200,
      responseTimeMs: 12,
    });
  } finally {
    globalThis.fetch = originalFetch;
    resetSupabaseClient();
  }
  assertEquals(captured.length, 1);
  const body = JSON.parse(captured[0].body ?? "{}") as Record<string, unknown>;
  assertEquals(body.p_trace_id, null);
});

Deno.test("recordApiRequest defaults app_platform to 'unknown' on the wire", async () => {
  // The production app_platform column is NOT NULL: an explicit null on the
  // wire fails the INSERT with 23502 and drops the row with its trace id
  // (t_7e384950 review). The wire must never carry a null platform.
  clearContext();
  resetSupabaseClient();
  const captured: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(captured);
  try {
    await recordApiRequest({
      endpoint: "/functions/v1/test",
      method: "GET",
      statusCode: 200,
      responseTimeMs: 12,
    });
  } finally {
    globalThis.fetch = originalFetch;
    resetSupabaseClient();
  }
  assertEquals(captured.length, 1);
  const body = JSON.parse(captured[0].body ?? "{}") as Record<string, unknown>;
  assertEquals(body.p_app_platform, "unknown");
});

Deno.test("trackRequest().end() threads the detected platform and trace id", async () => {
  clearContext();
  createContext(
    new Request("https://api.test/x", {
      headers: { traceparent: WEB_TRACEPARENT, "x-client-platform": "ios" },
    }),
    "test",
  );
  resetSupabaseClient();
  const captured: CapturedCall[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = stubFetch(captured);
  try {
    trackRequest("test").end(200, {
      endpoint: "/functions/v1/test",
      method: "GET",
    });
    // end() hands the RPC to EdgeRuntime.waitUntil when available; without
    // it the promise floats, so give it a tick to reach the stub.
    await new Promise((resolve) => setTimeout(resolve, 25));
  } finally {
    globalThis.fetch = originalFetch;
    resetSupabaseClient();
  }
  const rpcCall = captured.find((c) => c.url.includes("/rpc/record_request"));
  assertEquals(rpcCall !== undefined, true);
  const body = JSON.parse(rpcCall?.body ?? "{}") as Record<string, unknown>;
  assertEquals(body.p_app_platform, "ios");
  assertEquals(body.p_trace_id, TRACE_ID);
});
