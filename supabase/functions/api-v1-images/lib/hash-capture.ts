/**
 * Image-hash capture for the pre-publish blocklist (t_f96d93bf).
 *
 * Records the 64-bit dHash of every stored listing image, keyed by its public
 * URL, so public.enforce_image_blocklist() (migration 20261215150000) can
 * match listing writes against the known-bad set.
 *
 * Best-effort by contract: a capture failure (undecodable bytes, RLS/DB
 * hiccup) is logged and the upload still succeeds. A missing row means the
 * gate cannot match that image — it never means "allowed by policy"; the
 * blocking decision lives entirely in the database layer.
 *
 * Writes go through the service-role client seam (ctx.rpcClient ??
 * getSupabaseClient()) — same seam as the products handlers — so capture is
 * not constrained by the listing_image_hashes insert-own RLS policy (which
 * guards the table against client-role writes, e.g. the proxy path's
 * non-user-scoped filenames). Tests inject `rpcClient`.
 */

import { perceptualHashHex } from "../../_shared/perceptual-hash.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import { logger } from "../../_shared/logger.ts";
import type { HandlerContext } from "../../_shared/api-handler.ts";

export async function captureImageHash(
  ctx: HandlerContext,
  publicUrl: string,
  bytes: Uint8Array,
): Promise<void> {
  try {
    const phash = await perceptualHashHex(bytes);
    if (!phash) return;
    const writeClient = ctx.rpcClient ?? getSupabaseClient();
    const { error } = await writeClient
      .from("listing_image_hashes")
      .upsert(
        { image_url: publicUrl, phash },
        { onConflict: "image_url", ignoreDuplicates: true },
      );
    if (error) {
      logger.error(
        "Image hash capture failed",
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  } catch (error) {
    logger.error(
      "Image hash capture failed",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}
