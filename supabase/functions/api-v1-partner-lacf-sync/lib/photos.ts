/**
 * Partner photo reconciliation for the LACF sync.
 *
 * Photos: resolve before the write, so the listing gets the re-hosted URL in
 * the same transaction. A dry run writes nothing, so it downloads nothing.
 *
 * @module api-v1-partner-lacf-sync/lib/photos
 */

import { ensureBotListingCover } from "../../_shared/bot-listing-cover.ts";
import { downloadImage } from "../../_shared/image-utils.ts";
import { logger } from "../../_shared/logger.ts";
import { ensurePartnerCover } from "../../_shared/partner-sync/cover.ts";
import {
  type PartnerPhotoDeps,
  type PartnerPhotoSource,
  resolvePartnerPhoto,
} from "../../_shared/partner-sync/photo.ts";
import { STORAGE_BUCKETS } from "../../_shared/storage-constants.ts";
import { getAdminClient } from "../../_shared/supabase.ts";
import { uploadImage } from "../../_shared/upload-image.ts";
import type { PartnerRow } from "../../_shared/partner-sync/mapper.ts";
import { type ExistingPost, NETWORK, SYSTEM_OWNER } from "./constants.ts";

type AdminClient = ReturnType<typeof getAdminClient>;

/**
 * Resolves every row's photo against the partner attachment and the listing's
 * current state, mutating the rows in place. Returns how many photos actually
 * changed and which replaced object URLs the caller must clean up after the
 * write lands.
 */
export async function syncPartnerPhotos(
  admin: AdminClient,
  rows: PartnerRow[],
  live: boolean,
): Promise<{ photosUpdated: number; replaced: Set<string> }> {
  let photosUpdated = 0;
  const replaced = new Set<string>();
  if (live) {
    const { data: existing, error: existingError } = await admin
      .from("posts")
      .select("id, profile_id, fridge_id, images, metadata")
      .eq("network_key", NETWORK)
      .not("fridge_id", "is", null);
    if (existingError) throw existingError;
    const byFridge = new Map<string, ExistingPost>();
    for (const post of (existing ?? []) as ExistingPost[]) {
      if (post.fridge_id) byFridge.set(post.fridge_id, post);
    }

    const deps: PartnerPhotoDeps = {
      download: downloadImage,
      store: async (path, bytes, contentType) =>
        (await uploadImage(
          admin,
          STORAGE_BUCKETS.POSTS,
          path,
          bytes,
          contentType,
        )).publicUrl,
      readback: downloadImage,
    };

    const coverFor = (row: PartnerRow, current?: ExistingPost) =>
      ensurePartnerCover(
        {
          title: row.post_name,
          address: row.post_address,
          locationType: row.location_type,
          current: current
            ? {
              images: current.images,
              cover: current.metadata?.cover,
              profileId: current.profile_id,
            }
            : undefined,
          fallbackOwnerId: SYSTEM_OWNER,
        },
        {
          generate: async (input, ownerId) => {
            const cover = await ensureBotListingCover(input, ownerId, admin);
            return {
              images: cover.images,
              cover: cover.cover as unknown as Record<string, unknown>,
            };
          },
        },
      );

    for (const row of rows) {
      const current = byFridge.get(row.fridge_id);
      // Only a listed record needs a cover. A record that is not Active is
      // hidden anyway; its photo is fetched when it becomes Active.
      if ((row.partner_status ?? "").toLowerCase() !== "active") {
        row.images = current?.images ?? [];
        const kept = current?.metadata?.lacf?.photo;
        if (kept) row.metadata.lacf.photo = kept;
        else delete row.metadata.lacf.photo;
        const keptCover = current?.metadata?.cover;
        if (keptCover) row.metadata.cover = keptCover;
        else delete row.metadata.cover;
        continue;
      }
      const attachment = (row.metadata.lacf.photo as PartnerPhotoSource | null | undefined) ??
        null;
      let resolved: Awaited<ReturnType<typeof resolvePartnerPhoto>>;
      try {
        resolved = await resolvePartnerPhoto({
          ownerId: current?.profile_id ?? SYSTEM_OWNER,
          attachment,
          currentImages: current?.images ?? [],
          stored: current?.metadata?.lacf?.photo ?? null,
        }, deps);
      } catch (error) {
        // Fail closed on the download only: keep what the listing has, sync
        // the rest, and let the next run retry. Cover generation below is
        // deliberately outside this catch, so a cover failure cannot keep a
        // photo the partner removed.
        logger.warn("Partner photo refresh failed; keeping the current photo", {
          network: NETWORK,
          record_id: row.fridge_id,
          error: String(error).slice(0, 200),
        });
        row.images = current?.images ?? [];
        const kept = current?.metadata?.lacf?.photo;
        if (kept) row.metadata.lacf.photo = kept;
        else delete row.metadata.lacf.photo;
        if (row.images.length === 0) {
          const fallback = await coverFor(row, current);
          row.images = fallback.images;
          if (fallback.cover) row.metadata.cover = fallback.cover;
          else delete row.metadata.cover;
        } else {
          const keptCover = current?.metadata?.cover;
          if (keptCover) row.metadata.cover = keptCover;
          else delete row.metadata.cover;
        }
        continue;
      }

      if (resolved.images.length === 0) {
        const fallback = await coverFor(row, current);
        row.images = fallback.images;
        if (fallback.cover) row.metadata.cover = fallback.cover;
        else delete row.metadata.cover;
      } else {
        row.images = resolved.images;
        delete row.metadata.cover;
      }
      if (resolved.photo) row.metadata.lacf.photo = resolved.photo;
      else delete row.metadata.lacf.photo;
      if (resolved.replacedUrl) replaced.add(resolved.replacedUrl);
      if (
        resolved.replacedUrl ||
        (attachment === null && (current?.images?.length ?? 0) > 0)
      ) {
        photosUpdated += 1;
      }
    }
  }
  return { photosUpdated, replaced };
}
