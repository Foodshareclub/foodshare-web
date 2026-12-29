import { EnrichCloudBudgetExhausted } from "../_shared/ai-budget.ts";
import { assertEquals, assertRejects } from "@std/assert";
import { generateListingCover } from "../api-v1-products/lib/listing-cover-generation.ts";
import {
  type CoverDependencies,
  ensureListingCover,
} from "../api-v1-products/lib/listing-cover.ts";
import { RateLimitError, ServiceUnavailableError } from "../_shared/errors.ts";

const input = {
  title: "Camping stove",
  description: "Portable stove a@example.com",
  postType: "things",
  images: [],
};
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);

Deno.test("Z.ai request uses supported image model and redacted title/description context", async () => {
  const result = await generateListingCover(input, {
    apiKey: "test-key",
    killSwitchCheck: async () => true,
    fetch: ((url, init) => {
      assertEquals(url, "https://api.z.ai/api/paas/v4/images/generations");
      assertEquals(init?.redirect, "error");
      const body = JSON.parse(String(init?.body));
      assertEquals(body.model, "glm-image");
      assertEquals(body.size, "1280x1280");
      assertEquals(body.prompt.includes("Camping stove"), true);
      assertEquals(body.prompt.includes("Portable stove"), true);
      assertEquals(body.prompt.includes("a@example.com"), false);
      return Promise.resolve(
        Response.json({
          data: [{ url: "https://images.example.org/temporary.png?token=private" }],
        }),
      );
    }) as typeof fetch,
  });
  assertEquals(result.model, "glm-image");
});

Deno.test("provider failures and invalid image URLs fail without reflecting provider secrets", async () => {
  for (
    const response of [
      new Response("secret provider details", { status: 429 }),
      Response.json({ data: [] }),
      Response.json({ data: [{ url: "http://images.example.org/a.png" }] }),
      Response.json({ data: [{ url: "https://user:secret@example.org/a.png" }] }),
    ]
  ) {
    const error = await assertRejects(() =>
      generateListingCover(input, {
        apiKey: "test-key",
        killSwitchCheck: async () => true,
        fetch: (() => Promise.resolve(response)) as typeof fetch,
      }), ServiceUnavailableError);
    assertEquals(error.message, "Cover generation failed");
  }
});

Deno.test("background cover generation submits once and reads the asynchronous image result", async () => {
  const calls: string[] = [];
  const result = await generateListingCover(input, {
    apiKey: "test-key",
    killSwitchCheck: async () => true,
    background: true,
    fetch: ((url, init) => {
      calls.push(String(url));
      assertEquals(init?.redirect, "error");
      if (init?.method === "POST") {
        assertEquals(JSON.parse(String(init.body)).quality, undefined);
        return Promise.resolve(Response.json({ id: "task_123", task_status: "PROCESSING" }));
      }
      return Promise.resolve(
        Response.json({
          task_status: "SUCCESS",
          image_result: [{ url: "https://images.example.org/temporary.png" }],
        }),
      );
    }) as typeof fetch,
  });
  assertEquals(calls, [
    "https://api.z.ai/api/paas/v4/async/images/generations",
    "https://api.z.ai/api/paas/v4/async-result/task_123",
  ]);
  assertEquals(result.imageUrl, "https://images.example.org/temporary.png");
});

Deno.test("a malformed background task cannot redirect the status request", async () => {
  let calls = 0;
  await assertRejects(
    () =>
      generateListingCover(input, {
        apiKey: "test-key",
        killSwitchCheck: async () => true,
        background: true,
        fetch: (() => {
          calls++;
          return Promise.resolve(Response.json({ id: "../private" }));
        }) as typeof fetch,
      }),
    ServiceUnavailableError,
    "Cover generation failed",
  );
  assertEquals(calls, 1);
});

function dependencies(): CoverDependencies {
  return {
    quota: () => Promise.resolve(true),
    search: () => Promise.reject(new Error("No suitable licensed photo")),
    generate: () =>
      Promise.resolve({
        imageUrl: "https://example.org/temporary?secret=private",
        model: "glm-image",
      }),
    download: () => Promise.resolve(png),
    store: (path) =>
      Promise.resolve(`https://api.foodshare.club/storage/v1/object/public/food-images/${path}`),
    verify: () => Promise.resolve(png),
  };
}

Deno.test("generated fallback is persisted and verified with truthful provenance and no temporary URL", async () => {
  const result = await ensureListingCover(input, "owner", dependencies());
  assertEquals(result.images[0].includes("owner/generated-covers/"), true);
  assertEquals(result.cover?.kind, "generated");
  assertEquals(result.cover?.provider, "zai");
  if (result.cover?.kind !== "generated") throw new Error("expected generated provenance");
  assertEquals("license" in result.cover, false);
  assertEquals("confidence" in result.cover, false);
  assertEquals(JSON.stringify(result).includes("secret=private"), false);
  assertEquals(
    result.cover?.disclosure,
    "AI-generated illustration; not a photograph of the listed item",
  );
});

Deno.test("FLUX bytes are published with their provider and require a verified storage readback", async () => {
  const deps = dependencies();
  deps.generate = () =>
    Promise.resolve({
      bytes: png,
      provider: "huggingface",
      model: "black-forest-labs/FLUX.1-schnell",
    });
  deps.download = () => {
    throw new Error("Generated image bytes should not need a provider URL");
  };
  const result = await ensureListingCover(input, "owner", deps);
  assertEquals(result.images[0].includes("owner/generated-covers/"), true);
  if (result.cover?.kind !== "generated") throw new Error("expected generated provenance");
  assertEquals(result.cover.provider, "huggingface");
  assertEquals(result.cover.model, "black-forest-labs/FLUX.1-schnell");

  deps.verify = () => Promise.resolve(new Uint8Array([1]));
  await assertRejects(
    () => ensureListingCover(input, "owner", deps),
    Error,
    "Cover public readback verification failed",
  );
});

Deno.test("exhausted quota calls neither provider", async () => {
  const deps = dependencies();
  deps.quota = () => Promise.resolve(false);
  deps.generate = () => {
    throw new Error("Paid provider must not be called");
  };
  await assertRejects(() => ensureListingCover(input, "owner", deps), RateLimitError);
});

Deno.test("generated bytes must pass the same raster and public readback checks as references", async () => {
  const invalid = dependencies();
  invalid.download = () => Promise.resolve(new TextEncoder().encode("not an image"));
  invalid.store = () => {
    throw Error("Invalid generated bytes must not be stored");
  };
  await assertRejects(() => ensureListingCover(input, "owner", invalid), Error, "raster");
  const mismatched = dependencies();
  mismatched.verify = () => Promise.resolve(new Uint8Array([1]));
  await assertRejects(() => ensureListingCover(input, "owner", mismatched), Error, "readback");
});

Deno.test("generation timeouts have a retryable redacted category", async () => {
  for (const name of ["TimeoutError", "AbortError"]) {
    const error = await assertRejects(() =>
      generateListingCover(input, {
        apiKey: "test-key",
        killSwitchCheck: async () => true,
        timeoutMs: 90_000,
        fetch: (() =>
          Promise.reject(new DOMException("private provider detail", name))) as typeof fetch,
      }), ServiceUnavailableError);
    assertEquals(error.message, "Cover generation timed out");
  }
});

Deno.test("Z.ai does not submit a generation when enrichment cloud budget is denied", async () => {
  let requests = 0;
  await assertRejects(
    () =>
      generateListingCover(input, {
        apiKey: "test-key",
        killSwitchCheck: async () => true,
        beforeCloudRequest: () => Promise.reject(new EnrichCloudBudgetExhausted()),
        fetch: () => {
          requests++;
          return Promise.reject(new Error("unexpected provider request"));
        },
      }),
    EnrichCloudBudgetExhausted,
  );
  assertEquals(requests, 0);
});
