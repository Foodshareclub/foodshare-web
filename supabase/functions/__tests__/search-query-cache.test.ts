/**
 * Search query cache L2 tier (t_33854d13).
 *
 * No real Upstash is called: `globalThis.fetch` is replaced with a stub that
 * records commands and answers like Upstash does. The shared breaker is reset
 * between tests so an opened breaker in one case cannot leak into the next.
 *
 * The contract under test: a hit survives a cold isolate (L2 read), gets
 * stamped into the request context for metrics (t_3e5f4baa verdict (a)),
 * promotes into L1, and every Redis fault degrades to a miss — a cache
 * failure must never fail or distort a search.
 */
import { assert, assertEquals } from "@std/assert";
import { createContext, getContext } from "../_shared/context.ts";
import { resetUpstashBreakers } from "../_shared/upstash-breaker.ts";
import { cache } from "../_shared/cache.ts";
import {
  getQueryCache,
  l2State,
  resetQueryCacheForTests,
  setQueryCache,
} from "../api-v1-search/lib/query-cache.ts";
import type { SearchResponse } from "../api-v1-search/lib/types.ts";

const CREDS_ENV = {
  REDIS_HTTP_URL: "https://redis-search-cache-test.invalid",
  REDIS_HTTP_TOKEN: "search-cache-test-token",
};

interface Recorded {
  url: string;
  body: unknown;
}

function makeResponse(): SearchResponse {
  return {
    results: [
      {
        id: "1",
        score: 0.9,
        post_name: "pizza",
        post_description: "leftover pizza",
        category: "prepared",
        pickup_address: "1 Main St",
        coordinates_approximate: true,
        posted_at: "2026-12-28T00:00:00Z",
      },
    ],
    total: 1,
    mode: "hybrid",
    took_ms: 5,
    provider: "supabase_ai",
    cached: false,
  };
}

/** Run `fn` with fetch stubbed and creds set; returns the recorded commands. */
async function withFetch(
  responder: (req: Recorded) => Response | Promise<Response> | Error,
  fn: (requests: Recorded[]) => Promise<void>,
): Promise<void> {
  const realFetch = globalThis.fetch;
  const requests: Recorded[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const req: Recorded = {
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    };
    requests.push(req);
    const out = responder(req);
    return Promise.resolve(out instanceof Error ? Promise.reject(out) : out);
  }) as typeof fetch;
  try {
    await fn(requests);
  } finally {
    globalThis.fetch = realFetch;
  }
}

function okResult(result: unknown): Response {
  return new Response(JSON.stringify({ result }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

Deno.test("search query cache: L2 hit returns the entry, stamps the context, promotes to L1", async () => {
  resetQueryCacheForTests();
  resetUpstashBreakers();
  for (const [k, v] of Object.entries(CREDS_ENV)) Deno.env.set(k, v);

  const value = makeResponse();
  const key = `search:test-l2-hit-${Date.now()}`;

  await withFetch((req) => {
    assertEquals((req.body as string[])[0], "GET");
    assertEquals((req.body as string[])[1], `l2:${key}`);
    return okResult(JSON.stringify(value));
  }, async (requests) => {
    // Fresh request context, as createAPIHandler would provide.
    createContext(new Request("http://localhost/search?q=pizza"), "api-v1-search");
    assert(getContext()?.cacheHit !== true, "context must start unstamped");

    const got = await getQueryCache(key);
    assertEquals(got, value);
    assertEquals(getContext()?.cacheHit, true, "L2 hit must stamp cache_hit");
    assertEquals(requests.length, 1);

    // Promotion: an immediate second read is served by L1, no network.
    const again = await getQueryCache(key);
    assertEquals(again, value);
    assertEquals(requests.length, 1, "L1 promotion must skip the network");
  });

  // Cleanup so the L1 singleton does not bleed into other tests.
  // deno-lint-ignore no-explicit-any
  (cache as any).cache.delete(key);
  for (const k of Object.keys(CREDS_ENV)) Deno.env.delete(k);
});

Deno.test("search query cache: L2 miss returns null and the caller can write both tiers", async () => {
  resetQueryCacheForTests();
  resetUpstashBreakers();
  for (const [k, v] of Object.entries(CREDS_ENV)) Deno.env.set(k, v);

  const key = `search:test-l2-miss-${Date.now()}`;
  const value = makeResponse();

  await withFetch((req) => {
    const cmd = req.body as string[];
    if (cmd[0] === "GET") return okResult(null);
    if (cmd[0] === "SETEX") {
      assertEquals(cmd[1], `l2:${key}`);
      assertEquals(cmd[2], "300", "TTL must be QUERY_CACHE_TTL_MS in seconds");
      assertEquals(JSON.parse(cmd[3] as string), value);
      return okResult("OK");
    }
    throw new Error(`unexpected command ${cmd[0]}`);
  }, async () => {
    assertEquals(await getQueryCache(key), null);
    await setQueryCache(key, value);
    // Written entry is now readable from L1 without network.
    assertEquals(await getQueryCache(key), value);
  });

  // deno-lint-ignore no-explicit-any
  (cache as any).cache.delete(key);
  for (const k of Object.keys(CREDS_ENV)) Deno.env.delete(k);
});

Deno.test("search query cache: Redis faults degrade to a miss, never throw", async () => {
  resetQueryCacheForTests();
  resetUpstashBreakers();
  for (const [k, v] of Object.entries(CREDS_ENV)) Deno.env.set(k, v);

  const key = `search:test-l2-fault-${Date.now()}`;

  // Transport failure -> miss (and the breaker records it).
  await withFetch(() => new Error("connection refused"), async () => {
    assertEquals(await getQueryCache(key), null);
  });
  // Quota-style Upstash error -> miss.
  await withFetch(
    () =>
      new Response(
        JSON.stringify({ error: "ERR max requests limit exceeded" }),
        { status: 429 },
      ),
    async () => {
      assertEquals(await getQueryCache(`${key}-quota`), null);
    },
  );
  // Malformed entry -> discarded as a miss.
  await withFetch(() => okResult("{not json"), async () => {
    assertEquals(await getQueryCache(`${key}-badjson`), null);
  });
  // Wrong shape -> discarded as a miss.
  await withFetch(() => okResult(JSON.stringify({ hello: "world" })), async () => {
    assertEquals(await getQueryCache(`${key}-badshape`), null);
  });

  const state = l2State();
  assertEquals(state.configured, true);
  assert((state.errors as number) >= 3, `expected recorded errors, got ${JSON.stringify(state)}`);

  for (const k of Object.keys(CREDS_ENV)) Deno.env.delete(k);
});

Deno.test("search query cache: unconfigured Redis keeps L1-only behaviour", async () => {
  resetQueryCacheForTests();
  resetUpstashBreakers();
  for (const k of Object.keys(CREDS_ENV)) Deno.env.delete(k);

  const key = `search:test-l2-unconfigured-${Date.now()}`;
  const value = makeResponse();

  let redisFetches = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input) => {
    const url = input instanceof Request ? input.url : String(input);
    if (new URL(url).pathname.endsWith("/rpc/get_vault_secret")) {
      return Promise.resolve(Response.json(null));
    }
    redisFetches++;
    return Promise.reject(new Error("unexpected cache request"));
  };
  try {
    assertEquals(await getQueryCache(key), null);
    await setQueryCache(key, value);
    // L1 still works without Redis.
    assertEquals(await getQueryCache(key), value);
    assertEquals(redisFetches, 0, "unconfigured Redis must not receive requests");
    assertEquals(l2State().configured, false);
  } finally {
    globalThis.fetch = realFetch;
  }

  // deno-lint-ignore no-explicit-any
  (cache as any).cache.delete(key);
});
