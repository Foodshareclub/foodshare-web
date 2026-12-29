/**
 * Stock/placeholder dedup — perceptual hash (dHash) hard-reject before any
 * vision quota is spent (extracted from image-pipeline.ts; behavior-preserving).
 */

// =============================================================================
// Stock/placeholder dedup — perceptual hash (dHash)
// =============================================================================
//
// The architect addendum: a stock/placeholder candidate is a HARD reject
// before any vision quota is spent. The corpus is the estate's own
// placeholder assets (fingerprint-only: dHash values below, not the images).
//
// The dHash itself lives in _shared/perceptual-hash.ts (t_f96d93bf) — the
// upload capture path hashes listing images with the same params, so both
// sides must stay on one implementation.

/** Max differing bits (of 64) to count as the same asset. */
export const STOCK_HAMMING_THRESHOLD = 5;

/**
 * The estate's own placeholder assets, hashed at implementation time from
 * foodshare-web/public/placeholders/ (fingerprint-only record: dHashes, not
 * the images). Extend the stock fingerprint set without code changes via the
 * STOCK_IMAGE_HASHES env var (comma-separated 16-hex-digit dHashes).
 */
const PLACEHOLDER_DHASHES: readonly string[] = [
  // foodshare-web/public/placeholders/fridge.jpg
  "f3f3f3f3bfffedfd",
  // foodshare-web/public/placeholders/foodbank.jpg
  "01103131442c2920",
];

function hammingHex(a: string, b: string): number {
  let x = BigInt(`0x${a}`) ^ BigInt(`0x${b}`);
  let n = 0;
  while (x) {
    n += Number(x & 1n);
    x >>= 1n;
  }
  return n;
}

function stockCorpus(): string[] {
  // Filter built-ins too: an invalid entry must degrade the dedup, never
  // crash a verify (hammingHex parses hex).
  const extra = (Deno.env.get("STOCK_IMAGE_HASHES") || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter((s) => /^[0-9a-f]{16}$/.test(s));
  return [...PLACEHOLDER_DHASHES, ...extra].filter((s) => /^[0-9a-f]{16}$/.test(s));
}

export function matchesStockCorpus(hash: string): boolean {
  return stockCorpus().some((h) => hammingHex(hash, h) <= STOCK_HAMMING_THRESHOLD);
}
