import { assertEquals, assertRejects } from "@std/assert";
import { EmbeddingError, generateEmbedding } from "../_shared/embeddings.ts";
import { generateVectorEmbedding } from "../api-v1-vector-search/lib/providers.ts";
import { embedTexts } from "../api-v1-ai/lib/providers/embeddings.ts";

// Z.AI's embeddings API is the OpenAI-compatible route under /api/paas/v4.
// The estate called `/api/v2/embeddings` with an OpenAI model name, which is
// not a Z.AI path or model: the endpoint answered a body with neither
// `embeddings` nor `data`, the provider returned undefined, and semantic
// search died on `undefined.map` (500 ALL_PROVIDERS_FAILED).
const ZAI_ENDPOINT = "https://api.z.ai/api/paas/v4/embeddings";
const ZAI_MODEL = "embedding-3";

type Call = { url: string; body: Record<string, unknown> };

function mockFetch(payload: unknown, status = 200) {
  const calls: Call[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      body: init?.body ? JSON.parse(String(init.body)) : {},
    });
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

function useKeys(values: Record<string, string>) {
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(values)) {
    previous.set(name, Deno.env.get(name));
    Deno.env.set(name, value);
  }
  return () => {
    for (const [name, value] of previous) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  };
}

Deno.test("shared embeddings use Z.AI's documented route, model and body", async () => {
  const restoreKeys = useKeys({ ZAI_API_KEY: "test-key" });
  Deno.env.delete("HUGGINGFACE_ACCESS_TOKEN");
  const mock = mockFetch({ data: [{ embedding: [0.1, 0.2, 0.3] }], model: ZAI_MODEL });
  try {
    const result = await generateEmbedding("apple");
    assertEquals(mock.calls.length, 1);
    assertEquals(mock.calls[0].url, ZAI_ENDPOINT);
    assertEquals(mock.calls[0].body.model, ZAI_MODEL);
    assertEquals(mock.calls[0].body.input, ["apple"]);
    assertEquals(result.provider, "zep");
    assertEquals(result.dimensions, 1536);
    assertEquals(result.embedding[0], 0.1);
    assertEquals(result.embedding[2], 0.3);
    assertEquals(result.embedding[3], 0);
  } finally {
    mock.restore();
    restoreKeys();
  }
});

Deno.test("a response with no embeddings is a named error, not undefined.map", async () => {
  const restoreKeys = useKeys({ ZAI_API_KEY: "test-key" });
  Deno.env.delete("HUGGINGFACE_ACCESS_TOKEN");
  const mock = mockFetch({ code: 200, msg: "not an embedding response" });
  try {
    const error = await assertRejects(() => generateEmbedding("apple"), EmbeddingError);
    assertEquals(error.message.includes("usable embeddings for 1 inputs"), true);
    assertEquals(error.message.includes("reading 'map'"), false);
  } finally {
    mock.restore();
    restoreKeys();
  }
});

Deno.test("vector search's Z.AI fallback uses the same contract", async () => {
  const restoreKeys = useKeys({ ZAI_API_KEY: "test-key" });
  const mock = mockFetch({ data: [{ embedding: Array(1024).fill(0.5) }], model: ZAI_MODEL });
  try {
    // No Supabase.ai global in the test runtime, so the local provider is
    // skipped and the Z.AI fallback is the one under test.
    const result = await generateVectorEmbedding("apple");
    assertEquals(mock.calls.length, 1);
    assertEquals(mock.calls[0].url, ZAI_ENDPOINT);
    assertEquals(mock.calls[0].body.model, ZAI_MODEL);
    assertEquals(mock.calls[0].body.input, ["apple"]);
    assertEquals(result.provider, "z_ai");
    assertEquals(result.embedding.length, 384);
  } finally {
    mock.restore();
    restoreKeys();
  }
});

Deno.test("the AI embeddings route uses the local gte-small provider", async () => {
  const previousKey = Deno.env.get("ZAI_API_KEY");
  Deno.env.delete("ZAI_API_KEY");
  const originalSupabase = (globalThis as { Supabase?: unknown }).Supabase;
  (globalThis as { Supabase?: unknown }).Supabase = {
    ai: {
      Session: class {
        run(): Promise<ArrayLike<number>> {
          return Promise.resolve(new Float32Array(384).fill(0.5));
        }
      },
    },
  };
  try {
    const result = await embedTexts("apple");
    assertEquals(result.provider, "supabase_ai");
    assertEquals(result.model.includes("gte-small"), true);
    assertEquals(result.dimensions, 1536);
    assertEquals(result.embeddings[0].length, 1536);
    assertEquals(result.embeddings[0][0], 0.5);
  } finally {
    (globalThis as { Supabase?: unknown }).Supabase = originalSupabase;
    if (previousKey === undefined) Deno.env.delete("ZAI_API_KEY");
    else Deno.env.set("ZAI_API_KEY", previousKey);
  }
});

Deno.test("the runtime's local gte-small embedder is preferred when available", async () => {
  // The Z.AI account can lack the embedding entitlement (HTTP 400, code
  // 1211). The edge runtime's own ONNX model needs no key and no network, so
  // semantic search must use it before any remote provider.
  const previousKey = Deno.env.get("ZAI_API_KEY");
  Deno.env.delete("ZAI_API_KEY");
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
    const result = await generateEmbedding("apple");
    assertEquals(result.provider, "supabase_ai");
    assertEquals(result.dimensions, 1536);
    assertEquals(result.embedding[0], 0.25);
    assertEquals(result.embedding[383], 0.25);
    assertEquals(result.embedding[384], 0);
  } finally {
    (globalThis as { Supabase?: unknown }).Supabase = originalSupabase;
    if (previousKey === undefined) Deno.env.delete("ZAI_API_KEY");
    else Deno.env.set("ZAI_API_KEY", previousKey);
  }
});

Deno.test("no embedding provider requests the retired Z.AI path or model", async () => {
  const files = [
    new URL("../_shared/embeddings.ts", import.meta.url),
    new URL("../api-v1-vector-search/lib/providers.ts", import.meta.url),
  ];
  for (const file of files) {
    const source = await Deno.readTextFile(file);
    assertEquals(source.includes("api.z.ai/api/v2/embeddings"), false, file.pathname);
    assertEquals(source.includes('"text-embedding-3-small"'), false, file.pathname);
    assertEquals(source.includes("api/paas/v4/embeddings"), true, file.pathname);
  }

  // The AI route must not call a remote provider directly: it delegates to the
  // shared chain, whose primary provider is the runtime's local gte-small.
  const route = await Deno.readTextFile(
    new URL("../api-v1-ai/lib/providers/embeddings.ts", import.meta.url),
  );
  assertEquals(route.includes("_shared/embeddings.ts"), true);
});
