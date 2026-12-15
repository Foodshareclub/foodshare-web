/**
 * Perceptual hash (dHash) — shared across the AI stock-dedup pipeline and the
 * api-v1-images upload capture (t_f96d93bf pre-publish image blocklist).
 *
 * 64-bit dHash over a 9x8 luma grid, rendered as 16 lowercase hex chars.
 * Decode is pure JS (jpeg-js) — the edge runtime has no FFI, so native image
 * codecs are not an option. Null means "hash does not apply" (undecodable
 * container): callers decide their own fail-open/fail-closed semantics.
 *
 * The DB-side counterpart is public.phash_hamming() in migration
 * 20261215150000_image_blocklist_pre_publish.sql — same 16-hex format, same
 * bit layout (MSB-first over the row-major grid).
 */

import JPEG from "jpeg-js";

export const DHASH_WIDTH = 9;
export const DHASH_HEIGHT = 8;

/**
 * dHash (hex, 16 chars) of a JPEG buffer, or null when undecodable.
 */
export async function perceptualHashHex(
  bytes: Uint8Array,
): Promise<string | null> {
  try {
    const { data, width, height } = JPEG.decode(bytes, {
      maxMemoryUsageInMB: 64,
    });
    const grid = downscaleLuma(data, width, height, DHASH_WIDTH, DHASH_HEIGHT);
    let bits = 0n;
    for (let y = 0; y < DHASH_HEIGHT; y++) {
      for (let x = 0; x < DHASH_WIDTH - 1; x++) {
        bits = (bits << 1n) |
          (grid[y * DHASH_WIDTH + x] > grid[y * DHASH_WIDTH + x + 1] ? 1n : 0n);
      }
    }
    return bits.toString(16).padStart(16, "0");
  } catch {
    return null;
  }
}

/**
 * Downscale an RGBA buffer to w x h, returning a row-major luma grid.
 * Area sampling: each destination pixel averages its source tile; large
 * tiles are sampled on a stride to keep the cost bounded.
 */
export function downscaleLuma(
  data: Uint8Array,
  srcW: number,
  srcH: number,
  w: number,
  h: number,
): number[] {
  const out = new Array<number>(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y / h) * srcH);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) / h) * srcH));
    const ys = Math.max(1, Math.floor((y1 - y0) / 16));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x / w) * srcW);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) / w) * srcW));
      const xs = Math.max(1, Math.floor((x1 - x0) / 16));
      let sum = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy += ys) {
        for (let sx = x0; sx < x1; sx += xs) {
          const i = (sy * srcW + sx) * 4;
          sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          n++;
        }
      }
      out[y * w + x] = sum / n;
    }
  }
  return out;
}
