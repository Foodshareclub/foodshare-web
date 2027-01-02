import { assert, assertEquals } from "@std/assert";
import encode from "@jsquash/webp/encode.js";
import { imageVerify } from "./verify.ts";

// A WebP candidate must be normalized to JPEG and verified on the Studio
// (local) vision model, yielding a structured verdict without spending
// any cloud quota. The fixture is generated in-test with the same
// @jsquash/webp codec the production path decodes with, so the test
// exercises the real decode -> JPEG re-encode chain, not a stub.

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function makeWebPFixture(): Promise<Uint8Array> {
  const width = 128;
  const height = 128;
  const data = new Uint8ClampedArray(width * height * 4);
  const rand = mulberry32(42);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.floor(rand() * 256);
    data[i + 1] = Math.floor(rand() * 256);
    data[i + 2] = Math.floor(rand() * 256);
    data[i + 3] = 255;
  }
  const buffer = await encode(
    { data, width, height } as ImageData,
    { lossless: 1 },
  );
  return new Uint8Array(buffer);
}

const fakeSupabase = {
  from: () => ({
    select: () => ({
      eq: () => ({
        gte: () => ({
          single: async () => ({ data: null }),
        }),
      }),
    }),
    upsert: () => Promise.resolve({}),
  }),
};

Deno.test({
  name:
    "imageVerify: a WebP candidate is verified on Studio as JPEG and never touches the cloud quota hook",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const bytes = await makeWebPFixture();
    // Above the 5,000-byte photograph floor, so the size guard does not
    // short-circuit before vision is reached.
    assert(bytes.byteLength >= 5_000, `fixture is ${bytes.byteLength} bytes`);

    const studioBase = "http://studio.test:18081";
    const studioModel = "studio-vision-1";
    Deno.env.set("LOCAL_AI_BASE_URL", studioBase);
    Deno.env.set("LOCAL_AI_API_KEY", "studio-key");
    Deno.env.set("LOCAL_AI_MODEL", studioModel);

    const originalFetch = globalThis.fetch;
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    globalThis.fetch = async (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      const url = typeof input === "string" ? input : input.toString();
      calls.push({
        url,
        body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
      });
      return new Response(
        JSON.stringify({
          choices: [{
            message: {
              content: JSON.stringify({
                is_real_photo: true,
                matches_listing: true,
                signage_matches_name: true,
                is_outdoor_physical: true,
                score: 0.9,
                description: "A red community fridge on a city sidewalk.",
              }),
            },
          }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    let cloudCalls = 0;
    try {
      const result = await imageVerify(
        {
          image_url: "https://cdn.example.test/cover.webp",
          listing_name: "Riverside Community Fridge",
          post_type: "fridge",
          source_url: "https://cdn.example.test/cover.webp",
          own_page_meta: true,
        },
        fakeSupabase,
        {
          fetchImage: async () => ({ bytes, format: "webp" as const }),
          beforeCloudRequest: async () => {
            cloudCalls++;
          },
        },
      );

      assertEquals(cloudCalls, 0, "cloud quota hook must not be called");
      assertEquals(calls.length, 1, "exactly one vision request is made");
      assertEquals(calls[0].url, `${studioBase}/chat/completions`);
      assertEquals(calls[0].body.model, studioModel);

      const messages = calls[0].body.messages as {
        content: { type: string; image_url?: { url: string } }[];
      }[];
      const imagePart = messages[0].content.find((part) => part.type === "image_url");
      assert(imagePart?.image_url?.url.startsWith("data:image/jpeg;base64,"));

      assertEquals(result.model, studioModel);
      assertEquals(result.pass, true);
      assertEquals(result.score, 0.9);
      assertEquals(result.is_real_photo, true);
      assertEquals(result.matches_listing, true);
      assertEquals(result.description, "A red community fridge on a city sidewalk.");
      assertEquals(result.provenance.tie, true);
    } finally {
      globalThis.fetch = originalFetch;
      Deno.env.delete("LOCAL_AI_BASE_URL");
      Deno.env.delete("LOCAL_AI_API_KEY");
      Deno.env.delete("LOCAL_AI_MODEL");
    }
  },
});
