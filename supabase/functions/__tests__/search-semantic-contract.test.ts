import { assert, assertEquals, assertRejects } from "@std/assert";
import { executeSearch } from "../api-v1-search/lib/vector-search.ts";
import { verifyWebhookSignature } from "../api-v1-search/lib/vector-search.ts";
import { hasUnhealthyConfiguredProvider, searchStatus } from "../api-v1-search/lib/health.ts";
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
    anyEmbeddingHealthy: true,
    someEmbeddingUnhealthy: false,
  };
  assertEquals(searchStatus(base), "degraded");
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

Deno.test("batch indexing is guarded by the service credential, not a server-only key", async () => {
  // ADMIN_API_KEY is in SERVER_ONLY_SECRETS and never materialises in the
  // edge environment: checking it here made ?route=batch reject everyone.
  const source = await Deno.readTextFile(
    new URL("../api-v1-search/index.ts", import.meta.url),
  );
  assertEquals(source.includes("requireServiceAuth(request)"), true);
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
