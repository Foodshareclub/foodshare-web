import { assertEquals } from "@std/assert";
import { UpstashVectorClient } from "../_shared/upstash-vector.ts";

// Upstash Vector serves index statistics at GET /info. `stats()` asked for
// /stats, which is not a route: every caller got a 404, and the first caller to
// depend on it (the health route, which reports the indexed vector count) would
// have reported a provisioned index as broken.
Deno.test("vector stats read /info and map the index totals", async () => {
  const originalFetch = globalThis.fetch;
  let requested = "";
  globalThis.fetch = ((input: string | URL | Request) => {
    requested = String(input);
    return Promise.resolve(
      new Response(
        JSON.stringify({
          result: {
            vectorCount: 7,
            pendingVectorCount: 2,
            dimension: 1536,
            indexSize: 99,
            similarityFunction: "COSINE",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
  }) as typeof fetch;

  try {
    const client = new UpstashVectorClient({
      url: "https://index.example.upstash.io/",
      token: "test-token",
    });
    const stats = await client.stats();

    assertEquals(requested, "https://index.example.upstash.io/info");
    assertEquals(stats, {
      vectorCount: 7,
      pendingVectorCount: 2,
      dimensions: 1536,
      indexSize: 99,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
