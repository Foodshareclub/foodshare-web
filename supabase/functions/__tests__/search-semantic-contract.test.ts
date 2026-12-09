import { assert, assertEquals, assertRejects } from "@std/assert";
import { executeSearch, hydrateCoordinateFlags } from "../api-v1-search/lib/vector-search.ts";
import { type SearchResultItem, transformPostsToResults } from "../api-v1-search/lib/types.ts";
import { verifyWebhookSignature } from "../api-v1-search/lib/vector-search.ts";
import { getUpstashBreaker } from "../_shared/upstash-breaker.ts";
import { UPSTASH_VECTOR_BREAKER } from "../_shared/upstash-vector.ts";
import {
  hasUnhealthyConfiguredProvider,
  probeVectorStore,
  resetVectorProbeCache,
  searchHealthPayload,
  searchStatus,
} from "../api-v1-search/lib/health.ts";
import { AppError } from "../_shared/errors.ts";

// `mode=semantic` needs a vector store. Until UPSTASH_VECTOR_REST_URL/TOKEN
// are provisioned, the endpoint must answer a named 503 (an optional
// dependency is not configured) rather than an opaque 500. Hybrid search
// keeps its text leg either way.
Deno.test("an unconfigured provider is not an unhealthy one", () => {
  assertEquals(
    hasUnhealthyConfiguredProvider({
      supabase_ai: { configured: true, healthy: true },
      huggingface: { configured: false, healthy: false },
    }),
    false,
  );
  assertEquals(
    hasUnhealthyConfiguredProvider({
      supabase_ai: { configured: true, healthy: false },
      huggingface: { configured: false, healthy: false },
    }),
    true,
  );
});

// A configured store is not a working one: the breaker is closed until a
// request fails, so health has to read the index to earn its answer.
Deno.test("vector health reads the index instead of trusting the breaker", async () => {
  resetVectorProbeCache();
  const healthy = await probeVectorStore(() => ({
    probe: () => Promise.resolve({ vectorCount: 42 }),
  }));
  assertEquals(healthy, { configured: true, healthy: true, vectors: 42 });

  resetVectorProbeCache();
  const unreadable = await probeVectorStore(() => ({
    probe: () => Promise.reject(new Error("404")),
  }));
  assertEquals(unreadable, { configured: true, healthy: false, vectors: null });

  resetVectorProbeCache();
  const unconfigured = await probeVectorStore(() => {
    throw new Error("UPSTASH_VECTOR_REST_URL and UPSTASH_VECTOR_REST_TOKEN must be configured");
  });
  assertEquals(unconfigured, {
    configured: false,
    healthy: false,
    vectors: null,
  });
});

Deno.test("vector health reuses a probe answer instead of querying per call", async () => {
  resetVectorProbeCache();
  let calls = 0;
  const getClient = () => ({
    probe: () => {
      calls++;
      return Promise.resolve({ vectorCount: 7 });
    },
  });

  await probeVectorStore(getClient, 1_000);
  await probeVectorStore(getClient, 30_000);
  assertEquals(calls, 1, "a second read inside the TTL must not query the index");

  await probeVectorStore(getClient, 61_000);
  assertEquals(calls, 2, "the cache expires");
});

Deno.test("search health payload reports the index size and the three vector states", () => {
  const base = {
    version: "2.0.0",
    activeProvider: "supabase_ai",
    embeddings: { supabase_ai: { configured: true, healthy: true } },
    vectorBreaker: "closed" as const,
    cache: {},
  };

  const healthy = searchHealthPayload({
    ...base,
    vector: { configured: true, healthy: true, vectors: 12 },
  });
  assertEquals(healthy.status, "healthy");
  assertEquals(healthy.vector, {
    configured: true,
    healthy: true,
    vectors: 12,
    breaker: "closed",
  });

  const unreadable = searchHealthPayload({
    ...base,
    vector: { configured: true, healthy: false, vectors: null },
  });
  assertEquals(unreadable.status, "unhealthy");

  const missing = searchHealthPayload({
    ...base,
    vector: { configured: false, healthy: false, vectors: null },
  });
  assertEquals(missing.status, "degraded");
});

// The live failure this covers: the store answered a probe, so health said
// healthy while an open breaker sent every semantic query to the text
// fallback for ten minutes.
Deno.test("an open breaker cannot report healthy while search falls back", () => {
  const base = {
    version: "2.0.0",
    activeProvider: "supabase_ai",
    embeddings: { supabase_ai: { configured: true, healthy: true } },
    vector: { configured: true, healthy: true, vectors: 12 },
    cache: {},
  };

  for (const breaker of ["open", "half-open"] as const) {
    const payload = searchHealthPayload({ ...base, vectorBreaker: breaker });
    assertEquals(payload.status, "degraded");
    assertEquals(payload.vector, {
      configured: true,
      healthy: true,
      vectors: 12,
      breaker,
    });
  }
});

async function hmacHex(secret: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(body));
  return Array.from(new Uint8Array(signature))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

Deno.test("the index webhook fails closed when no secret is configured", async () => {
  // Returning true here made ?route=index an anonymous write path: any caller
  // could delete or overwrite post vectors once a vector store existed.
  const previous = Deno.env.get("WEBHOOK_SECRET");
  Deno.env.delete("WEBHOOK_SECRET");
  try {
    const request = new Request(
      "https://api.foodshare.club/functions/v1/api-v1-search?route=index",
      {
        method: "POST",
      },
    );
    assertEquals(await verifyWebhookSignature(request, '{"type":"DELETE"}'), false);
  } finally {
    if (previous !== undefined) Deno.env.set("WEBHOOK_SECRET", previous);
  }
});

Deno.test("the index webhook accepts only a body HMAC signed with the secret", async () => {
  const secret = "test-webhook-secret";
  const body = '{"type":"DELETE","record":{"id":"abc"}}';
  const previous = Deno.env.get("WEBHOOK_SECRET");
  Deno.env.set("WEBHOOK_SECRET", secret);
  try {
    const signed = new Request(
      "https://api.foodshare.club/functions/v1/api-v1-search?route=index",
      {
        method: "POST",
        headers: { "x-webhook-signature": await hmacHex(secret, body) },
      },
    );
    assertEquals(await verifyWebhookSignature(signed, body), true);

    const unsigned = new Request(
      "https://api.foodshare.club/functions/v1/api-v1-search?route=index",
      {
        method: "POST",
      },
    );
    assertEquals(await verifyWebhookSignature(unsigned, body), false);

    const wrong = new Request("https://api.foodshare.club/functions/v1/api-v1-search?route=index", {
      method: "POST",
      headers: { "x-webhook-signature": await hmacHex(secret, body + "x") },
    });
    assertEquals(await verifyWebhookSignature(wrong, body), false);
  } finally {
    if (previous === undefined) Deno.env.delete("WEBHOOK_SECRET");
    else Deno.env.set("WEBHOOK_SECRET", previous);
  }
});

Deno.test("a missing optional vector store degrades health instead of failing it", () => {
  const base = {
    vectorConfigured: false,
    vectorHealthy: false,
    vectorBreakerOpen: false,
    anyEmbeddingHealthy: true,
    someEmbeddingUnhealthy: false,
  };
  assertEquals(searchStatus(base), "degraded");
  assertEquals(
    searchStatus({ ...base, vectorBreakerOpen: true }),
    "degraded",
    "an open breaker degrades search even while the store is readable",
  );
  assertEquals(
    searchStatus({ ...base, someEmbeddingUnhealthy: true }),
    "degraded",
  );
  assertEquals(
    searchStatus({ ...base, vectorConfigured: true }),
    "unhealthy",
  );
  assertEquals(
    searchStatus({ ...base, anyEmbeddingHealthy: false }),
    "unhealthy",
  );
  assertEquals(
    searchStatus({
      ...base,
      vectorConfigured: true,
      vectorHealthy: true,
    }),
    "healthy",
  );
});

Deno.test("both vector-write routes are guarded by the service credential", async () => {
  // ADMIN_API_KEY is in SERVER_ONLY_SECRETS and never materialises in the
  // edge environment: checking it here made ?route=batch reject everyone.
  // Assert per branch: one substring check passed even while only the batch
  // route was guarded, so it could not catch an open index route.
  const source = await Deno.readTextFile(
    new URL("../api-v1-search/index.ts", import.meta.url),
  );
  const indexBranch = source.slice(
    source.indexOf('route === "index"'),
    source.indexOf('route === "batch"'),
  );
  const batchBranch = source.slice(
    source.indexOf('route === "batch"'),
    source.indexOf("// Default POST"),
  );
  assert(indexBranch.includes("requireServiceAuth(request)"));
  assert(batchBranch.includes("requireServiceAuth(request)"));
  assertEquals(source.includes('Deno.env.get("ADMIN_API_KEY")'), false);
});

Deno.test("semantic mode answers 503 SEMANTIC_UNAVAILABLE without a vector store", async () => {
  const previousUrl = Deno.env.get("UPSTASH_VECTOR_REST_URL");
  const previousToken = Deno.env.get("UPSTASH_VECTOR_REST_TOKEN");
  Deno.env.delete("UPSTASH_VECTOR_REST_URL");
  Deno.env.delete("UPSTASH_VECTOR_REST_TOKEN");

  const originalSupabase = (globalThis as { Supabase?: unknown }).Supabase;
  (globalThis as { Supabase?: unknown }).Supabase = {
    ai: {
      Session: class {
        run(): Promise<ArrayLike<number>> {
          return Promise.resolve(new Float32Array(384).fill(0.25));
        }
      },
    },
  };

  try {
    const error = await assertRejects(
      () => executeSearch({} as never, "apple", "semantic", 3, 0),
    );
    assert(error instanceof AppError);
    assertEquals(error.code, "SEMANTIC_UNAVAILABLE");
    assertEquals(error.statusCode, 503);
    assertEquals(error.retryable, false);
  } finally {
    (globalThis as { Supabase?: unknown }).Supabase = originalSupabase;
    if (previousUrl === undefined) Deno.env.delete("UPSTASH_VECTOR_REST_URL");
    else Deno.env.set("UPSTASH_VECTOR_REST_URL", previousUrl);
    if (previousToken === undefined) Deno.env.delete("UPSTASH_VECTOR_REST_TOKEN");
    else Deno.env.set("UPSTASH_VECTOR_REST_TOKEN", previousToken);
  }
});

Deno.test("semantic mode marks its text fallback while the vector breaker is open", async () => {
  // Once a vector store is provisioned, a quota/auth/timeout failure opens
  // the breaker. Answering from PostgreSQL then is deliberate, but the
  // response must not pass those matches off as semantic results -- and the
  // text rows must still reach the caller under the marker.
  const breaker = getUpstashBreaker(UPSTASH_VECTOR_BREAKER);
  const builder: Record<string, unknown> = {};
  const chain = () => builder;
  Object.assign(builder, {
    select: chain,
    eq: chain,
    in: chain,
    or: chain,
    order: chain,
    textSearch: chain,
    gte: chain,
    ilike: chain,
    maybeSingle: chain,
    range: () =>
      Promise.resolve({
        data: [{
          id: "1",
          post_name: "Tomato box",
          post_description: "Ripe tomatoes",
          post_address: "1 Main St",
          categories: { name: "Produce" },
          created_at: "2026-12-01T00:00:00Z",
        }],
        error: null,
        count: 1,
      }),
  });
  const supabase = { from: () => builder };

  breaker.recordFailure("quota");
  try {
    const result = await executeSearch(
      supabase as never,
      "apple",
      "semantic",
      3,
      0,
    );
    assertEquals(result.fallback, "text");
    assertEquals(result.results.length, 1);
    assertEquals(result.results[0].post_name, "Tomato box");
  } finally {
    breaker.reset();
  }
});

Deno.test("search results carry the view's coordinate-accuracy flag", () => {
  const [publicPlace, privateRow] = transformPostsToResults([
    {
      id: 11688,
      post_name: "Community Pantry",
      post_address: "8209 Judette Ave, Sacramento",
      latitude: 38.48965,
      longitude: -121.40266,
      coordinates_approximate: false,
      created_at: "2026-12-03T00:00:00Z",
    },
    {
      id: 4,
      post_name: "Homegrown tomatoes",
      post_address: "Sacramento, CA",
      latitude: 38.5824500575266,
      longitude: -121.494540565349,
      coordinates_approximate: true,
      created_at: "2026-12-03T00:00:00Z",
    },
  ]);
  assertEquals(publicPlace.coordinates_approximate, false);
  assertEquals(privateRow.coordinates_approximate, true);
});

Deno.test("a missing coordinate flag is never reported as exact", () => {
  const [row] = transformPostsToResults([{ id: 5, post_name: "x", created_at: "" }]);
  assertEquals(row.coordinates_approximate, true);
});

Deno.test("semantic hits read the flag from the view", async () => {
  const supabase = {
    from: (table: string) => {
      assertEquals(table, "posts_with_location");
      return {
        select: () => ({
          in: (_column: string, ids: number[]) =>
            Promise.resolve({
              data: ids.map((id) => ({
                id,
                coordinates_approximate: id === 11688 ? false : true,
              })),
              error: null,
            }),
        }),
      };
    },
  };
  const hit = (id: string): SearchResultItem => ({
    id,
    score: 1,
    post_name: id,
    post_description: "",
    category: "",
    pickup_address: "",
    posted_at: "",
    coordinates_approximate: true,
  });
  const [publicPlace, privateRow] = await hydrateCoordinateFlags(supabase, [
    hit("11688"),
    hit("4"),
  ]);
  assertEquals(publicPlace.coordinates_approximate, false);
  assertEquals(privateRow.coordinates_approximate, true);
});

Deno.test("a failed flag lookup leaves every hit approximate", async () => {
  const supabase = {
    from: () => ({
      select: () => ({
        in: () => Promise.resolve({ data: null, error: { message: "boom" } }),
      }),
    }),
  };
  const hit = {
    id: "11688",
    score: 1,
    post_name: "p",
    post_description: "",
    category: "",
    pickup_address: "",
    posted_at: "",
    coordinates_approximate: true,
  } satisfies SearchResultItem;
  const [result] = await hydrateCoordinateFlags(supabase, [hit]);
  assertEquals(result.coordinates_approximate, true);
});
