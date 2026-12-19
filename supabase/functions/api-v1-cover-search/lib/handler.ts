import { created, type HandlerContext } from "../../_shared/api-handler.ts";
import { AuthenticationError, ValidationError } from "../../_shared/errors.ts";
import { checkRateLimit } from "../../api-v1-images/lib/storage.ts";
import { z } from "../../_shared/schemas/common.ts";
import { LISTING, sanitizeHtml } from "../../_shared/validation-rules.ts";
import { validateProductImageUrls } from "../../_shared/storage-urls.ts";
import { postTypeSchema } from "../../api-v1-products/lib/schemas.ts";
import { createListingCover } from "../../api-v1-products/lib/listing-cover.ts";
import {
  type ImageSourceKind,
  imageSourceKind,
  placedImageSources,
  preservedImageSources,
} from "../../_shared/image-sources.ts";

export const coverSearchSchema = z.object({
  postId: z.number().int().positive().optional(),
  title: z.string().min(LISTING.title.minLength).max(LISTING.title.maxLength).optional(),
  description: z.string().max(LISTING.description.maxLength).optional(),
  postType: postTypeSchema.optional(),
  images: z.array(z.url()).max(5).default([]),
});

export async function handleCoverSearch(
  ctx: HandlerContext<z.infer<typeof coverSearchSchema>>,
): Promise<Response> {
  if (!ctx.userId) throw new AuthenticationError();

  let title = ctx.body.title;
  let description = ctx.body.description;
  let postType = ctx.body.postType;
  const postId = ctx.body.postId;
  // The stored per-image map, for the branch that places nothing.
  let priorImageSources: unknown;

  if (postId) {
    const { data: post, error: postErr } = await ctx.supabase
      .from("posts")
      .select("id, post_name, post_description, post_type, profile_id, images, metadata")
      .eq("id", postId)
      .maybeSingle();

    if (postErr || !post) {
      throw new ValidationError(`Post #${postId} not found`);
    }

    title = title ?? post.post_name;
    description = description ?? post.post_description;
    postType = postType ?? post.post_type;
    priorImageSources = (post.metadata as Record<string, unknown> | null)?.image_sources;
  }

  if (!title || !postType) {
    throw new ValidationError("title and postType are required");
  }

  const imageCheck = await validateProductImageUrls(ctx.body.images);
  if (!imageCheck.valid) {
    throw new ValidationError("Existing photos must belong to FoodShare Storage");
  }

  const sanitizedTitle = sanitizeHtml(title);
  const sanitizedDescription = description ? sanitizeHtml(description) : undefined;

  // The real image-upload quota gate (design doc t_06350342 §3.2-5): the
  // previous always-true stub (`{ quota: () => Promise.resolve(true) }`)
  // bypassed consume_image_upload_quota that the S6 default wiring honors.
  // Same gate as listing-cover.ts's default quota dep; on exhaustion the
  // RateLimitError fires loudly per the overrides-loud invariant.
  const userId = ctx.userId;
  const result = await createListingCover(
    {
      title: sanitizedTitle,
      description: sanitizedDescription,
      postType,
      images: ctx.body.images,
    },
    userId,
    ctx.supabase,
    ctx.ctx?.requestId || "",
    { quota: () => checkRateLimit(userId, ctx.supabase) },
  );

  if (postId && result.images && result.images.length > 0) {
    const now = new Date().toISOString();
    const cover = result.cover;
    const coverSourceImage = cover?.kind === "reference" ? cover.sourceImageUrl : undefined;
    const coverProvider = cover && (cover.kind === "reference" || cover.kind === "generated")
      ? cover.provider
      : undefined;
    const coverModel = cover && (cover.kind === "reference" || cover.kind === "generated")
      ? cover.model
      : undefined;
    const coverConfidence = cover?.kind === "reference" ? cover.confidence : undefined;
    const newMetadata = {
      cover: result.cover,
      image_provenance: {
        source_url: coverSourceImage || result.images[0],
        source: coverProvider || "wikimedia-commons",
        verify_score: coverConfidence ?? (cover?.kind === "generated" ? 0 : 1.0),
        verify_model: coverModel || "commons-search-v1",
        crawled_at: now,
        placed_at: now,
        status: "placed",
        query_type: postType,
      },
      // Per-image source recording for the URLs this write places. An
      // unrecognised cover tier records nothing rather than guessing.
      image_sources: imageSourceKind(cover)
        ? placedImageSources({
          images: result.images,
          kind: imageSourceKind(cover) as ImageSourceKind,
          cover,
          recordedAt: now,
        })
        : preservedImageSources(priorImageSources, result.images),
    };

    await ctx.supabase
      .from("posts")
      .update({
        images: result.images,
        metadata: newMetadata,
      })
      .eq("id", postId);
  }

  return created(result, ctx);
}
