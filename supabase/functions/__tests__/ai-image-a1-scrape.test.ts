/**
 * a1Scrape — own-presence extraction. Regression coverage for the
 * a1-exhausted backlog (t_839378af): listing pages whose images are
 * CDN-hosted (Jetpack Photon, social CDNs) were dropped by the old
 * exact-host rule, and www→apex / http→https canonical redirects yielded
 * no HTML at all because the pinned fetch rejects 3xx.
 *
 * Hermetic: DNS is stubbed to a public IP and HTML is injected through
 * the fetchHtml seam, so no network is touched.
 */
import { assert, assertEquals } from "@std/assert";
import { a1Scrape } from "../api-v1-ai/lib/providers/image-pipeline/a1-scrape.ts";
import { evaluateProvenance } from "../api-v1-ai/lib/providers/image-pipeline/provenance.ts";
import type { ImageVerifyInput } from "../api-v1-ai/lib/providers/image-pipeline/types.ts";

const PUBLIC_IP = "93.184.216.34";

const denoShim = Deno as unknown as {
  resolveDns?: (_name: string, _type: "A" | "AAAA") => Promise<string[]>;
};

function stubDns(): () => void {
  const original = denoShim.resolveDns;
  denoShim.resolveDns =
    ((_name: string, _type: "A" | "AAAA") =>
      Promise.resolve(_type === "A" ? [PUBLIC_IP] : [])) as NonNullable<typeof denoShim.resolveDns>;
  return () => {
    denoShim.resolveDns = original;
  };
}

async function scrape(
  url: string,
  html: string | ((url: string) => string | null),
): Promise<{ urls: string[]; metas: boolean[]; calls: string[] }> {
  const restore = stubDns();
  const calls: string[] = [];
  try {
    const candidates = await a1Scrape(url, {
      fetchHtml: (attempt: string) => {
        calls.push(attempt);
        return Promise.resolve(typeof html === "function" ? html(attempt) : html);
      },
    });
    return {
      urls: candidates.map((c) => c.url),
      metas: candidates.map((c) => c.ownPageMeta === true),
      calls,
    };
  } finally {
    restore();
  }
}

Deno.test("a1Scrape: Photon og:image path-anchored to the own host is kept, flagged as own-page meta", async () => {
  const html = `<html><head>
    <meta property="og:image" content="https://i0.wp.com/parnellfridge.example/wp-content/uploads/fridge.jpg">
    <meta name="twitter:image" content="https://i1.wp.com/other.example/wp-content/uploads/stolen.jpg">
  </head><body></body></html>`;
  const { urls, metas } = await scrape("https://parnellfridge.example/", html);
  assertEquals(urls, [
    "https://i0.wp.com/parnellfridge.example/wp-content/uploads/fridge.jpg",
  ]);
  assertEquals(metas, [true]);
});

Deno.test("a1Scrape: subdomain <img> is kept without the meta flag; unrelated CDN is dropped", async () => {
  const html = `<html><body>
    <img src="https://images.parnellfridge.example/fridge.jpg">
    <img src="https://other-cdn.example/shared/fridge.jpg">
    <img src="/local/fridge.jpg">
  </body></html>`;
  const { urls, metas } = await scrape("https://www.parnellfridge.example/", html);
  assertEquals(urls, [
    "https://images.parnellfridge.example/fridge.jpg",
    "https://www.parnellfridge.example/local/fridge.jpg",
  ]);
  assertEquals(metas, [false, false]);
});

Deno.test("a1Scrape: social CDN images count only for facebook/instagram presences", async () => {
  const html = `<html><head>
    <meta property="og:image" content="https://scontent-sjc6-1.xx.fbcdn.net/v/t39.30808-1/profile.jpg">
  </head><body>
    <img src="https://scontent-sjc6-1.cdninstagram.com/v/t51/post.jpg">
    <img src="https://assets.softr-files.com/assets/og.png">
  </body></html>`;
  const fb = await scrape("https://www.facebook.com/somefridge", html);
  assertEquals(fb.urls, [
    "https://scontent-sjc6-1.xx.fbcdn.net/v/t39.30808-1/profile.jpg",
    "https://scontent-sjc6-1.cdninstagram.com/v/t51/post.jpg",
  ]);
  assertEquals(fb.metas, [true, false]);

  const site = await scrape("https://parnellfridge.example/", html);
  assertEquals(site.urls, []);
});

Deno.test("a1Scrape: srcset first entry, secure_url meta, dedupe, and non-photo filtering", async () => {
  const html = `<html><head>
    <meta property="og:image:secure_url" content="https://parnellfridge.example/photos/main.jpg">
  </head><body>
    <img srcset="https://parnellfridge.example/photos/small.jpg 480w, https://parnellfridge.example/photos/large.jpg 1024w">
    <img src="https://parnellfridge.example/photos/main.jpg">
    <img src="https://parnellfridge.example/img/logo.svg">
    <img src="https://parnellfridge.example/static/img/mapmarkers/red.png">
    <img src="https://parnellfridge.example/favicon.ico">
    <source srcset="https://parnellfridge.example/photos/webp.jpg 800w">
  </body></html>`;
  const { urls } = await scrape("https://parnellfridge.example/", html);
  assertEquals(urls, [
    "https://parnellfridge.example/photos/main.jpg",
    "https://parnellfridge.example/photos/small.jpg",
    "https://parnellfridge.example/photos/webp.jpg",
  ]);
});

Deno.test("a1Scrape: www→apex fallback fetches the apex URL when www returns no HTML", async () => {
  const html = `<html><head>
    <meta property="og:image" content="https://abfoodpantry.example/fridge.jpg">
  </head></html>`;
  const { urls, calls } = await scrape(
    "https://www.abfoodpantry.example/",
    (attempt) => attempt.startsWith("https://abfoodpantry.example/") ? html : null,
  );
  assertEquals(urls, ["https://abfoodpantry.example/fridge.jpg"]);
  assertEquals(calls, [
    "https://www.abfoodpantry.example/",
    "https://abfoodpantry.example/",
  ]);
});

Deno.test("a1Scrape: http listing falls back to https", async () => {
  const html = `<img src="https://plain.example/fridge.jpg">`;
  const { urls, calls } = await scrape(
    "http://plain.example/",
    (attempt) => attempt.startsWith("https://") ? html : null,
  );
  assertEquals(urls, ["https://plain.example/fridge.jpg"]);
  assert(calls[0] === "http://plain.example/" && calls[1] === "https://plain.example/");
});

Deno.test("a1Scrape: no HTML on any variant yields no candidates", async () => {
  const { urls } = await scrape("https://dead.example/", () => null);
  assertEquals(urls, []);
});

function verifyInput(over: Partial<ImageVerifyInput> = {}): ImageVerifyInput {
  return {
    image_url: "https://i0.wp.com/parnellfridge.example/fridge.jpg",
    listing_name: "Parnell Community Fridge",
    post_type: "fridge",
    listing_website: "https://parnellfridge.example",
    source_url: "https://i0.wp.com/parnellfridge.example/fridge.jpg",
    ...over,
  };
}

Deno.test("provenance: own-page meta ties an off-domain CDN candidate (own_presence)", () => {
  const verdict = evaluateProvenance(verifyInput({ own_page_meta: true }), false, null);
  assertEquals(verdict.tie, true);
  assertEquals(verdict.basis, "own_presence");
});

Deno.test("provenance: the same CDN candidate without the meta flag does not tie", () => {
  const verdict = evaluateProvenance(verifyInput(), false, null);
  assertEquals(verdict.tie, false);
  assertEquals(verdict.basis, "none");
});
