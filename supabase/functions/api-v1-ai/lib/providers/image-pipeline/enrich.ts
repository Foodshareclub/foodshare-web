/**
 * enrichListing — full pipeline orchestrator: a1 scrape → (a2 SERP) →
 * verify → place, with the Telegram user-photo recovery and the
 * reference/generated cover fallback tiers (extracted from
 * image-pipeline.ts; behavior-preserving).
 */

import { EnrichCloudBudgetExhausted } from "../../../../_shared/ai-budget.ts";
import { AiBudgetExceededError } from "../../../../_shared/errors.ts";
import {
  type ImageSourceKind,
  imageSourceKind,
  mergeImageSources,
  placedImageSources,
} from "../../../../_shared/image-sources.ts";
import { downloadImage } from "../../../../_shared/image-utils.ts";
import { logger } from "../../../../_shared/logger.ts";
import { isOwnStorageUrl } from "../../../../_shared/storage-urls.ts";
import { getSecret } from "../../../../_shared/vault.ts";
import {
  CoverBudgetExhausted,
  createListingCover,
  rasterType,
} from "../../../../api-v1-products/lib/listing-cover.ts";
import { searchListingReference } from "../../../../api-v1-products/lib/listing-cover-search.ts";
import { routeCoverGeneration } from "../../../../api-v1-products/lib/cover-model-routing.ts";
import { a1Scrape } from "./a1-scrape.ts";
import { domainOf } from "./provenance.ts";
import { imageSearch } from "./search.ts";
import { fetchVerifiedImageBytes } from "./ssrf-fetch.ts";
import {
  type EnrichListingDeps,
  type EnrichListingInput,
  type EnrichListingResult,
  type ImageCandidate,
  type ImageVerifyResult,
} from "./types.ts";
import { imageVerify } from "./verify.ts";

// =============================================================================
// enrichListing — Full pipeline orchestrator: a1 scrape → (a2 SERP) → place
// =============================================================================

export async function enrichListing(
  input: EnrichListingInput,
  // deno-lint-ignore no-explicit-any
  supabase: any,
  deps: EnrichListingDeps = {},
): Promise<EnrichListingResult> {
  const postId = input.post_id;
  const attempts: Record<string, string> = {};

  // 1. Read the listing
  const { data: post, error: postErr } = await supabase
    .from("posts")
    .select(
      "id, version, profile_id, post_name, post_description, post_address, post_type, fridge_id, website, metadata, images",
    )
    .eq("id", postId)
    .single();

  if (postErr || !post) {
    return {
      status: "failed",
      post_id: postId,
      error: postErr?.message || "Post not found",
      attempts: 0,
    };
  }

  const postType = post.post_type || "food";
  const isLocation = postType === "fridge" || postType === "foodbank" || postType === "pantry";
  const name = post.post_name || "";
  const address = post.post_address || undefined;
  // posts has no city/state columns — the host listing carries them, plus the
  // coordinates the EXIF-GPS provenance signal needs.
  let city: string | undefined;
  let state: string | undefined;
  let hostCompany: string | undefined;
  let listingLat: number | undefined;
  let listingLng: number | undefined;
  if (post.fridge_id) {
    const { data: fridge } = await supabase
      .from("community_fridges")
      .select("city, state, host_company, latitude, longitude")
      .eq("id", post.fridge_id)
      .maybeSingle();
    city = fridge?.city ?? undefined;
    state = fridge?.state ?? undefined;
    hostCompany = fridge?.host_company ?? undefined;
    listingLat = fridge?.latitude ?? undefined;
    listingLng = fridge?.longitude ?? undefined;
  }

  // 2. Idempotency requires a readable primary backend cover. Historical
  // provenance and a live secondary URL cannot prove the displayed cover works.
  const primary = Array.isArray(post.images) ? post.images[0] : undefined;
  const provenance = post.metadata?.image_provenance;
  const needsLocationCoverUpgrade = isLocation && (
    post.metadata?.cover?.kind === "title-card" ||
    (post.metadata?.cover?.locationNameVerified !== true &&
      typeof primary === "string" && primary.includes("/reference-covers/"))
  );
  if (
    typeof primary === "string" && provenance?.status === "placed" && !needsLocationCoverUpgrade
  ) {
    try {
      if (await isOwnStorageUrl(primary)) {
        rasterType(await (deps.readPlacedCover ?? downloadImage)(primary));
        return {
          status: "skipped",
          post_id: postId,
          image_url: primary,
          provenance,
          attempts: 0,
        };
      }
    } catch {
      // Continue through the authentic-photo and relevant-cover repair tiers.
      // Keep old images behind the replacement; never delete customer photos.
    }
  }

  // 2.5 Ingest user-uploaded photo from Telegram if present (preserves authentic user photos)
  const rawImages = Array.isArray(post.images) ? post.images : [];
  // Replacing a full gallery must not discard the displaced owner's photo.
  // Persist the complete reference history in the same version-checked write
  // as the new cover; retain the three-image client gallery contract.
  const coverImageArchive = [
    ...new Set([
      ...(Array.isArray(post.metadata?.cover_image_archive)
        ? post.metadata.cover_image_archive
        : []),
      ...rawImages,
    ].filter((value: unknown): value is string => typeof value === "string")),
  ];
  const telegramFileId = rawImages.find((img: unknown) =>
    typeof img === "string" && img.startsWith("AgAC") && img.length > 20
  );

  if (
    telegramFileId &&
    ((await getSecret("TELEGRAM_BOT_TOKEN")) || Deno.env.get("TELEGRAM_BOT_TOKEN"))
  ) {
    try {
      const { downloadAndUploadTelegramFile } = await import(
        "../../../../telegram-bot-foodshare/services/telegram-files.ts"
      );
      const uploadedUrl = await downloadAndUploadTelegramFile(telegramFileId as string, 0);
      if (uploadedUrl) {
        const now = new Date().toISOString();
        const newMetadata = {
          ...(post.metadata || {}),
          image_provenance: {
            source_url: uploadedUrl,
            source: "telegram-user-upload",
            verify_score: 1.0,
            verify_model: "telegram-file-ingest",
            crawled_at: now,
            placed_at: now,
            status: "placed",
            query_type: postType,
          },
          // The owner's own photograph, re-hosted: recorded as `owned`.
          image_sources: mergeImageSources(
            post.metadata?.image_sources,
            placedImageSources({ images: [uploadedUrl], kind: "owned" }),
            [uploadedUrl],
          ),
        };
        const { error: updateErr } = await supabase
          .from("posts")
          .update({ images: [uploadedUrl], metadata: newMetadata })
          .eq("id", postId)
          .eq("version", post.version)
          .select("id")
          .single();

        if (!updateErr) {
          logger.info("enrichListing: recovered authentic user photo from Telegram", {
            post_id: postId,
            image: uploadedUrl,
          });
          return {
            status: "placed",
            post_id: postId,
            image_url: uploadedUrl,
            provenance: newMetadata.image_provenance,
            attempts: 1,
          };
        }
      }
    } catch (err) {
      logger.warn("Telegram photo recovery failed, proceeding to cover search", {
        post_id: postId,
        error: String(err),
      });
    }
  }

  // 3. A1/A2 tier: scrape website or SERP for fridge/foodbank
  let candidates: ImageCandidate[] = [];
  let source = "a1-own-domain";
  const explicitWebsite = post.website?.trim();
  // Legacy location imports put the official URL in a dedicated description section.
  const website = explicitWebsite && explicitWebsite !== "-"
    ? explicitWebsite
    : post.post_description?.match(/^\[WEBSITE\][ \t]*\r?\n[ \t]*(https?:\/\/[^\s]+)[ \t]*\r?$/mi)
      ?.[1] ??
      null;

  let placeFallbackReason: string | undefined;
  let coverFallbackError: string | undefined;
  authenticPlace: if (isLocation) {
    if (website) {
      try {
        candidates = await a1Scrape(website, { fetchHtml: deps.fetchHtml });
        attempts.a1 = `scraped ${
          website.slice(0, 40)
        } → ${candidates.length} own-domain candidates`;
      } catch (err) {
        attempts.a1 = `error: ${String(err).slice(0, 80)}`;
      }
    } else {
      attempts.a1 = "no website on listing";
    }

    // 4. A2 tier (FALLBACK, operator-gated): SERP external search
    if (candidates.length === 0) {
      const allowSerp = Deno.env.get("ALLOW_SERP_FALLBACK") === "true";
      if (allowSerp) {
        source = "a2-serp";
        try {
          const searchResult = await imageSearch(
            {
              name,
              city,
              state,
              post_type: postType as "fridge" | "foodbank",
              max_results: 10,
            },
            supabase,
            deps.beforeCloudRequest,
          );
          candidates = searchResult.candidates;
          attempts.a2 = `serp found ${candidates.length}`;
        } catch (err) {
          if (err instanceof EnrichCloudBudgetExhausted) throw err;
          attempts.a2 = `error: ${String(err).slice(0, 80)}`;
        }
      } else {
        attempts.a2 = "gated (ALLOW_SERP_FALLBACK not set)";
      }
    }

    if (candidates.length === 0) {
      // Carry the a1 outcome into the failure reason: without it, a
      // "a1 exhausted" last_error cannot distinguish SSRF fail-closed,
      // a fetch error, and a site with no usable images.
      placeFallbackReason = website
        ? `no usable own-domain image (a1: ${attempts.a1}; a2 gated)`
        : "no website + a2 gated";
      break authenticPlace;
    }

    // 4. Verify candidate images if any found
    let verifiedUrl: string | null = null;
    let verifyResult: ImageVerifyResult | null = null;
    let verifyAttempts = 0;
    let lastRejectLeg = "";
    const maxVerify = Math.min(candidates.length, 5);

    for (const candidate of candidates.slice(0, maxVerify)) {
      verifyAttempts++;
      try {
        const result = await imageVerify(
          {
            image_url: candidate.url,
            listing_name: name,
            listing_address: address,
            post_type: postType as "fridge" | "foodbank",
            source_url: candidate.url,
            source_domain: domainOf(candidate.url) ?? undefined,
            listing_website: website ?? undefined,
            host_company: hostCompany,
            listing_lat: listingLat,
            listing_lng: listingLng,
            own_page_meta: candidate.ownPageMeta,
          },
          supabase,
          { fetchImage: deps.fetchImage, beforeCloudRequest: deps.beforeCloudRequest },
        );
        attempts[`verify_${verifyAttempts}`] =
          `score=${result.score} pass=${result.pass} basis=${result.provenance.basis}`;
        if (result.pass) {
          verifiedUrl = candidate.url;
          verifyResult = result;
          break;
        }
        // Record which leg rejected this candidate: without it, a
        // "no candidate passed verification" last_error is undiagnosable
        // (169 rows, 2026-12-31 profile).
        lastRejectLeg = !result.is_real_photo
          ? "is_real_photo"
          : !result.matches_listing
          ? "provenance"
          : `score<=0.7 (${result.score})`;
        attempts[`verify_${verifyAttempts}`] += ` leg=${lastRejectLeg}`;
      } catch (err) {
        if (err instanceof EnrichCloudBudgetExhausted) throw err;
        attempts[`verify_${verifyAttempts}`] = `error: ${String(err).slice(0, 80)}`;
      }
    }

    if (!verifiedUrl || !verifyResult) {
      placeFallbackReason = lastRejectLeg
        ? `no candidate passed verification (last leg: ${lastRejectLeg})`
        : "no candidate passed verification";
      break authenticPlace;
    }

    // 5. Fetch — SSRF-safe: resolve + validate, then pinned fetch.
    const stage = await (deps.fetchBytes ?? fetchVerifiedImageBytes)(verifiedUrl);
    if ("error" in stage) {
      placeFallbackReason = `fetch: ${stage.error}`;
      break authenticPlace;
    }

    const imageData: Uint8Array = stage.bytes;
    const contentType = stage.contentType;
    attempts.fetch = `${(imageData.byteLength / 1024).toFixed(1)}KB ${contentType}`;

    // 6. Place — upload to storage + update DB
    const safeName = name.replace(/[^a-z0-9]/gi, "-").toLowerCase().slice(0, 50) ||
      `post-${postId}`;
    const storagePath = `fridge-foodbank/${postId}-${safeName}.jpg`;
    const now = new Date().toISOString();

    try {
      // Upload to Supabase Storage
      const { error: uploadErr } = await supabase.storage
        .from("posts")
        .upload(storagePath, new Blob([imageData.buffer as ArrayBuffer], { type: contentType }), {
          contentType,
          upsert: true,
        });
      if (uploadErr) throw new Error(uploadErr.message);

      // Get the public URL
      const { data: urlData } = supabase.storage.from("posts").getPublicUrl(storagePath);
      const imageUrl = urlData.publicUrl;

      // Update the post: set images[0] + provenance
      const existingImages = post.images && post.images.length > 0 ? post.images : [];
      const newImages = [imageUrl, ...existingImages.slice(0, 2)]; // keep max 3
      const metadata = { ...post.metadata };
      delete metadata.cover;
      const newMetadata = {
        ...metadata,
        cover_image_archive: coverImageArchive,
        image_provenance: {
          source_url: verifiedUrl,
          source_domain: verifyResult.provenance.source_domain,
          signal_basis: verifyResult.provenance.basis,
          source, // "a1-own-domain" | "a2-serp"
          verify_score: verifyResult.score,
          verify_model: verifyResult.model,
          verify_description: verifyResult.description,
          ...(verifyResult.perceptual_hash
            ? { perceptual_hash: verifyResult.perceptual_hash }
            : {}),
          crawled_at: now,
          placed_at: now,
          status: "placed",
          query_type: postType,
        },
        // The scraped candidate is a fetched image; the gallery URLs kept
        // alongside it retain whatever an earlier writer recorded.
        image_sources: mergeImageSources(
          post.metadata?.image_sources,
          placedImageSources({
            images: [imageUrl],
            kind: "fetched",
            recordedAt: now,
          }),
          newImages,
        ),
      };

      const { error: updateErr } = await supabase
        .from("posts")
        .update({ images: newImages, metadata: newMetadata })
        .eq("id", postId)
        .eq("version", post.version)
        .select("id")
        .single();
      if (updateErr) throw new Error(updateErr.message);

      attempts.place = `storage+db ok`;
      logger.info("enrichListing: placed", {
        post_id: postId,
        image: imageUrl.slice(0, 80),
        score: verifyResult.score,
        model: verifyResult.model,
      });

      return {
        status: "placed",
        post_id: postId,
        image_url: imageUrl,
        provenance: newMetadata.image_provenance,
        attempts: verifyAttempts,
      };
    } catch (err) {
      attempts.place = `error: ${String(err).slice(0, 100)}`;
      return {
        status: "fell_through",
        post_id: postId,
        error: `place: ${String(err).slice(0, 100)}`,
        attempts: verifyAttempts,
      };
    }
  }

  // 7. A missing place photo also needs a durable cover. Reference/generated
  // provenance and disclosure distinguish this fallback from an authentic site photo.
  const privateAddress = isLocation ? undefined : address?.trim();
  const addressPattern = privateAddress
    ? new RegExp(
      privateAddress.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"),
      "giu",
    )
    : undefined;
  const coverText = (text: string | null | undefined) =>
    addressPattern ? text?.replace(addressPattern, " ") : text;
  try {
    const coverResult = await (deps.createCover ?? createListingCover)(
      {
        title: coverText(post.post_name)?.trim() || "Community Food",
        description: coverText(post.post_description)?.trim() || undefined,
        postType,
        images: [],
        requireSubjectMatch: isLocation,
      },
      post.profile_id || "system",
      supabase,
      `enrich-${postId}`,
      {
        quota: () => Promise.resolve(true),
        search: (input) =>
          searchListingReference(input, { beforeCloudRequest: deps.beforeCloudRequest }),
        // This existing queue tier has no interactive client waiting for creation.
        generate: (input) =>
          routeCoverGeneration(input, {
            background: true,
            timeoutMs: 90_000,
            beforeCloudRequest: deps.beforeCloudRequest,
          }),
      },
    );

    if (coverResult.images && coverResult.images.length > 0) {
      const imageUrl = coverResult.images[0];
      const now = new Date().toISOString();
      const cover = coverResult.cover;
      const coverSourceImage = cover?.kind === "reference" ? cover.sourceImageUrl : undefined;
      const coverProvider = cover && (cover.kind === "reference" || cover.kind === "generated")
        ? cover.provider
        : undefined;
      const coverModel = cover && (cover.kind === "reference" || cover.kind === "generated")
        ? cover.model
        : undefined;
      const coverConfidence = cover?.kind === "reference" ? cover.confidence : undefined;
      const newMetadata = {
        ...(post.metadata || {}),
        cover_image_archive: coverImageArchive,
        cover: coverResult.cover,
        image_provenance: {
          source_url: coverSourceImage || imageUrl,
          source: coverProvider || "commons-search-v1",
          verify_score: coverConfidence ?? (cover?.kind === "generated" ? 0 : 1.0),
          verify_model: coverModel || "commons-search-v1",
          crawled_at: now,
          placed_at: now,
          status: "placed",
          query_type: post.post_type || "food",
        },
        // The ladder named the cover's tier; the gallery URLs carried along
        // from the previous row keep whatever an earlier writer recorded. An
        // unrecognised tier records nothing rather than guessing a kind.
        image_sources: mergeImageSources(
          post.metadata?.image_sources,
          imageSourceKind(cover)
            ? placedImageSources({
              images: [imageUrl],
              kind: imageSourceKind(cover) as ImageSourceKind,
              cover,
              recordedAt: now,
            })
            : {},
          [
            imageUrl,
            ...rawImages.filter((url: unknown) =>
              typeof url === "string" && /^https?:\/\//.test(url) && url !== imageUrl
            ),
          ].slice(0, 3),
        ),
      };

      const { error: updateErr } = await supabase
        .from("posts")
        .update({
          images: [
            imageUrl,
            ...rawImages.filter((url: unknown) =>
              typeof url === "string" && /^https?:\/\//.test(url) && url !== imageUrl
            ),
          ].slice(0, 3),
          metadata: newMetadata,
        })
        .eq("id", postId)
        .eq("version", post.version)
        .select("id")
        .single();

      if (updateErr) {
        return {
          status: "fell_through",
          post_id: postId,
          error: `cover persistence: ${updateErr.message}`,
          attempts: 1,
        };
      }

      return {
        status: "placed",
        post_id: postId,
        image_url: imageUrl,
        provenance: newMetadata.image_provenance,
        attempts: 1,
      };
    }
  } catch (err) {
    if (err instanceof CoverBudgetExhausted) {
      throw new AiBudgetExceededError("cover_generate");
    }
    const message = err instanceof Error ? err.message : String(err);
    // Keep the failure reason for the queue's last_error: without it the
    // row only says "no usable cover" and the failing sub-lane (reference
    // search vs. generation provider) is indistinguishable in the data.
    if (err instanceof EnrichCloudBudgetExhausted) throw err;
    coverFallbackError = message.slice(0, 160);
    logger.warn("createListingCover fallback failed in enrichListing", {
      postId,
      error: message,
    });
  }

  return {
    status: "fell_through",
    post_id: postId,
    error: `no usable reference/generated cover${
      placeFallbackReason ? `: ${placeFallbackReason}` : ""
    }${coverFallbackError ? `; cover: ${coverFallbackError}` : ""}`,
    attempts: 1,
  };
}
