/**
 * Regression guard for the listing-photo upload 500 (production, 2026-12-11).
 *
 * compressImage races TinyPNG against Cloudinary. Cloudinary credentials are
 * not provisioned in this deployment, so compressWithCloudinary rejects
 * synchronously with "Cloudinary credentials not set" — instantly, before the
 * slower-but-healthy TinyPNG network round-trip can resolve. Under
 * Promise.race that fast rejection won, so every upload >= 100 KiB failed with
 * a 500 and listing photo posts broke. The orchestrator now uses Promise.any:
 * the first SUCCESS wins, individual rejections are tolerated, and it rejects
 * only when every provider fails.
 *
 * Hermetic: globalThis.fetch is stubbed; no real network is touched.
 */

import { assertEquals, assertRejects } from "@std/assert";
import { compressImage } from "../_shared/compression/service.ts";

const CLOUDINARY_NAMES = [
  "CLOUDINARY_CLOUD_NAME",
  "CLOUDINARY_API_KEY",
  "CLOUDINARY_API_SECRET",
] as const;

const BIG = new Uint8Array(150 * 1024); // >= 100 KiB threshold -> compresses
const SMALL = new Uint8Array(64 * 1024); // < 100 KiB -> compression skipped

/** Stub fetch so TinyPNG's shrink+resize succeed (or fail, per `tinypngOk`). */
function stubFetch(tinypngOk: boolean): () => void {
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;

    if (url.startsWith("https://api.tinify.com/shrink")) {
      if (!tinypngOk) {
        return Promise.resolve(new Response("upstream error", { status: 500 }));
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({ output: { url: "https://api.tinify.com/output/fake" } }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }

    if (url.startsWith("https://api.tinify.com/output/fake")) {
      if (!tinypngOk) {
        return Promise.resolve(new Response("upstream error", { status: 500 }));
      }
      return Promise.resolve(
        new Response(new Uint8Array([0xde, 0xad, 0xbe, 0xef]), { status: 200 }),
      );
    }

    // Transparent for anything else (e.g. localhost in other suites).
    return realFetch(input, init);
  }) as typeof fetch;

  return () => {
    globalThis.fetch = realFetch;
  };
}

/** Provision TinyPNG via env and remove any Cloudinary credentials. */
function provisionTinyOnly(): () => void {
  const names = ["TINYPNG_API_KEY", ...CLOUDINARY_NAMES];
  const previous = names.map((n) => Deno.env.get(n));
  Deno.env.set("TINYPNG_API_KEY", "test-tinypng-key");
  for (const n of CLOUDINARY_NAMES) Deno.env.delete(n);
  return () => {
    names.forEach((n, i) => {
      const v = previous[i];
      if (v === undefined) Deno.env.delete(n);
      else Deno.env.set(n, v);
    });
  };
}

Deno.test(
  "compressImage: resolves via TinyPNG when Cloudinary is unconfigured (regression: prod 500 'Cloudinary credentials not set')",
  async () => {
    const restoreEnv = provisionTinyOnly();
    const restoreFetch = stubFetch(true);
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
  "compressImage: rejects when every provider fails (a real outage is not swallowed)",
  async () => {
    const restoreEnv = provisionTinyOnly();
    const restoreFetch = stubFetch(false); // TinyPNG errors; Cloudinary has no creds
    try {
      await assertRejects(() => compressImage(BIG, 800), Error);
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
