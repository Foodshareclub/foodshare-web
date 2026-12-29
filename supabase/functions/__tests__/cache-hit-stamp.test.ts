/**
 * Per-request cache_hit stamp tests (t_3e5f4baa).
 *
 * The audit found metrics.api_requests.cache_hit=false on 100% of rows
 * across 50 endpoints while the cache layers demonstrably served hits
 * (live probe: repeated api-v1-search queries returned cached:true).
 * Cause: the record_request writer never passed p_cache_hit, so every row
 * fell to the column DEFAULT false. These tests pin the fix:
 *
 * 1. markCacheHit() stamps the request context (and is a safe no-op with
 *    no context — cron, startup, tests).
 * 2. A shared-EdgeCache hit stamps the context; a miss does not.
 * 3. recordApiRequest puts the context flag on the wire as p_cache_hit
 *    (true when stamped, false otherwise) — same request lifecycle as the
 *    trace_id read, so trackRequest().end() carries it.
 */

import { assertEquals } from "@std/assert";
import { clearContext, createContext, getContext, markCacheHit } from "../_shared/context.ts";
import { cache } from "../_shared/cache.ts";
import { recordApiRequest } from "../_shared/metrics.ts";
import { resetSupabaseClient } from "../_shared/supabase.ts";

Deno.env.set("SUPABASE_URL", "http://localhost:54321");
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-key");

interface CapturedCall {
  url: string;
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
      body: typeof init?.body === "string" ? init.body : null,
    });
    return new Response(JSON.stringify([]), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

function newRequestContext(): void {
  clearContext();
  createContext(new Request("https://api.test/x"), "test");
}

Deno.test("markCacheHit stamps the request context", () => {
  newRequestContext();
  assertEquals(getContext()?.cacheHit, undefined);
  markCacheHit();
  assertEquals(getContext()?.cacheHit, true);
  // Idempotent.
  markCacheHit();
  assertEquals(getContext()?.cacheHit, true);
});

Deno.test("markCacheHit is a no-op without a request context", () => {
  clearContext();
  // Must not throw: cron jobs, startup, and test isolates call cache
  // layers outside any request.
  markCacheHit();
  assertEquals(getContext(), null);
});

Deno.test("shared EdgeCache hit stamps the context; miss does not", () => {
  const key = `cache-hit-stamp:${crypto.randomUUID()}`;
  cache.clear();

  newRequestContext();
  assertEquals(cache.get(key), null); // miss
  assertEquals(getContext()?.cacheHit, undefined);

  cache.set(key, { served: true }, 60_000);
  newRequestContext();
  assertEquals(cache.get(key), { served: true }); // hit
  assertEquals(getContext()?.cacheHit, true);

  cache.clear();
});

Deno.test("recordApiRequest sends p_cache_hit=true when the context is stamped", async () => {
  newRequestContext();
  markCacheHit();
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
  assertEquals(body.p_cache_hit, true);
});

Deno.test("recordApiRequest sends p_cache_hit=false without a stamp", async () => {
  newRequestContext();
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
  assertEquals(body.p_cache_hit, false);
});

Deno.test("recordApiRequest sends p_cache_hit=false with no request context", async () => {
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
  assertEquals(body.p_cache_hit, false);
});
