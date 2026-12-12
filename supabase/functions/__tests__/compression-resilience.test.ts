/**
 * Regression guard for the listing-photo upload 500 (production, 2026-12-11).
 *
 * compressImage runs TinyPNG and Cloudinary together. Cloudinary credentials
 * are not provisioned in this deployment, so compressWithCloudinary rejects
 * with "Cloudinary credentials not set" before the slower-but-healthy TinyPNG
 * network round-trip can resolve. Under Promise.race that fast rejection won,
 * so every upload >= 100 KiB failed with a 500 and listing photo posts broke.
 * The orchestrator now uses Promise.any: the first SUCCESS wins, individual
 * rejections are tolerated, and it rejects only when every provider fails.
 *
 * Hermetic: globalThis.fetch is stubbed and any unexpected request fails.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { compressImage } from "../_shared/compression/service.ts";

const CLOUDINARY_ENV = [
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
] as const;

const BIG = new Uint8Array(150 * 1024); // >= 100 KiB threshold -> compresses
const SMALL = new Uint8Array(64 * 1024); // < 100 KiB -> compression skipped

/** Stub fetch for each provider; an unexpected URL fails the test. */
function stubFetch(healthy: { tinypng: boolean; cloudinary: boolean }): () => void {
  const realFetch = globalThis.fetch;
  const bytes = (value: number[]) => new Response(new Uint8Array(value), { status: 200 });
  const json = (value: unknown) =>
    new Response(JSON.stringify(value), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const failure = () => new Response("upstream error", { status: 500 });

  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

    if (url.startsWith("https://api.tinify.com/shrink")) {
      return Promise.resolve(
        healthy.tinypng
          ? json({ output: { url: "https://api.tinify.com/output/fake" } })
          : failure(),
      );
    }
    if (url.startsWith("https://api.tinify.com/output/fake")) {
      return Promise.resolve(
        healthy.tinypng ? bytes([0xde, 0xad, 0xbe, 0xef]) : failure(),
      );
    }
    if (url.startsWith("https://api.cloudinary.com/")) {
      return Promise.resolve(
        healthy.cloudinary
          ? json({ secure_url: "https://res.cloudinary.com/demo/image/upload/fake.jpg" })
          : failure(),
      );
    }
    if (url.startsWith("https://res.cloudinary.com/")) {
      return Promise.resolve(healthy.cloudinary ? bytes([0xca, 0xfe]) : failure());
    }

    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;

  return () => {
    globalThis.fetch = realFetch;
  };
}

/** Set the credentials of the named providers and clear the others. */
function provision(providers: { tinypng?: boolean; cloudinary?: boolean }): () => void {
  const names = ["TINYPNG_API_KEY", ...CLOUDINARY_ENV];
  const previous = names.map((name) => Deno.env.get(name));

  if (providers.tinypng) Deno.env.set("TINYPNG_API_KEY", "test-tinypng-key");
  else Deno.env.delete("TINYPNG_API_KEY");

  if (providers.cloudinary) {
    Deno.env.set("CLOUDINARY_CLOUD_NAME", "demo");
    Deno.env.set("CLOUDINARY_API_KEY", "test-key");
    Deno.env.set("CLOUDINARY_API_SECRET", "test-secret");
  } else {
    for (const name of CLOUDINARY_ENV) Deno.env.delete(name);
  }

  return () => {
    names.forEach((name, index) => {
      const value = previous[index];
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    });
  };
}

Deno.test(
  "compressImage: resolves via TinyPNG when Cloudinary is unconfigured (regression: prod 500 'Cloudinary credentials not set')",
  async () => {
    const restoreEnv = provision({ tinypng: true });
    const restoreFetch = stubFetch({ tinypng: true, cloudinary: true });
    try {
      const result = await compressImage(BIG, 800);
      assertEquals(result.service, "tinypng");
      assertEquals(result.method, "tinypng");
      assertEquals(Array.from(result.buffer), [0xde, 0xad, 0xbe, 0xef]);
    } finally {
      restoreFetch();
      restoreEnv();
    }
  },
);

Deno.test(
  "compressImage: resolves via Cloudinary when TinyPNG is unconfigured (the symmetric case)",
  async () => {
    const restoreEnv = provision({ cloudinary: true });
    const restoreFetch = stubFetch({ tinypng: true, cloudinary: true });
    try {
      const result = await compressImage(BIG, 800);
      assertEquals(result.service, "cloudinary");
      assertEquals(result.method, "cloudinary");
      assertEquals(Array.from(result.buffer), [0xca, 0xfe]);
    } finally {
      restoreFetch();
      restoreEnv();
    }
  },
);

Deno.test(
  "compressImage: an all-provider failure keeps every provider's reason",
  async () => {
    const restoreEnv = provision({ tinypng: true }); // Cloudinary stays unconfigured
    const restoreFetch = stubFetch({ tinypng: false, cloudinary: false });
    try {
      let caught: unknown;
      try {
        await compressImage(BIG, 800);
      } catch (error) {
        caught = error;
      }
      assert(caught instanceof Error);
      assertStringIncludes(caught.message, "TinyPNG failed: 500");
      assertStringIncludes(caught.message, "Cloudinary credentials not set");
    } finally {
      restoreFetch();
      restoreEnv();
    }
  },
);

Deno.test(
  "compressImage: skips compression below the 100 KiB threshold (no provider call)",
  async () => {
    // Poison fetch: if compression were attempted below the threshold, this throws.
    const realFetch = globalThis.fetch;
    globalThis.fetch = (() => {
      throw new Error("fetch must not be called below the 100 KiB threshold");
    }) as typeof fetch;
    try {
      const result = await compressImage(SMALL, 800);
      assertEquals(result.method, "none");
      assertEquals(result.service, "none");
      assertEquals(result.buffer, SMALL);
    } finally {
      globalThis.fetch = realFetch;
    }
  },
);
