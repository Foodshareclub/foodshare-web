/**
 * Product API v1 POST Create Handler
 */

import type { HandlerContext } from "../../../_shared/api-handler.ts";
import { created } from "../../../_shared/api-handler.ts";
import { AuthenticationError, ServerError, ValidationError } from "../../../_shared/errors.ts";
import { getSupabaseClient } from "../../../_shared/supabase.ts";
import { logger } from "../../../_shared/logger.ts";
import { sanitizeHtml } from "../../../_shared/validation-rules.ts";
import { validateProductImageUrls } from "../../../_shared/storage-urls.ts";
import type { CreateProductBody } from "../schemas.ts";
import { transformProduct } from "../transformers.ts";
import { cache } from "../../../_shared/cache.ts";
import { classifyListing } from "../classification.ts";
import { predictListingCategory } from "../classification-ai.ts";
import { createListingCover } from "../listing-cover.ts";

/** Narrow seams for tests; production always uses the real implementations. */
export interface CreateProductDependencies {
  validateImages?: typeof validateProductImageUrls;
  cover?: typeof createListingCover;
}

export async function createProduct(
  ctx: HandlerContext<CreateProductBody>,
  dependencies: CreateProductDependencies = {},
): Promise<Response> {
  const { supabase, userId, body } = ctx;

  if (!userId) {
    throw new AuthenticationError();
  }

  const imageCheck = await (dependencies.validateImages ?? validateProductImageUrls)(body.images);
  if (!imageCheck.valid) {
    throw new ValidationError(
      "Images must be available in our storage. Upload them through our image API",
      { invalidUrls: imageCheck.invalidUrls },
    );
  }

  const sanitizedTitle = sanitizeHtml(body.title);
  const sanitizedDescription = body.description ? sanitizeHtml(body.description) : undefined;
  const sanitizedPickupAddress = body.pickupAddress ? sanitizeHtml(body.pickupAddress) : undefined;
  const sanitizedPickupTime = body.pickupTime ? sanitizeHtml(body.pickupTime) : undefined;

  if (body.latitude === undefined || body.longitude === undefined) {
    // Same shape as `validate_listing`'s errors, so callers see one format
    // whether the location is rejected here or by the database rules.
    throw new ValidationError("Location coordinates are required", [
      {
        field: "location",
        code: "VALIDATION_REQUIRED",
        message: "Location coordinates are required",
      },
    ]);
  }

  // `ctx.supabase` carries the caller's JWT and the anon key, so RLS applies.
  // The containment migrations revoke direct listing writes from client roles:
  // serving a write is the edge function's job, through service_role. Resolve
  // it only here: an unauthenticated or invalid request must fail before any
  // privileged client is constructed. Tests inject `ctx.rpcClient`.
  const writeClient = ctx.rpcClient ?? getSupabaseClient();
  const coverResult = await (dependencies.cover ?? createListingCover)(
    {
      title: sanitizedTitle,
      description: sanitizedDescription,
      postType: body.postType,
      images: body.images,
    },
    userId,
    writeClient,
    ctx.ctx?.requestId || "",
  );

  // `validate_listing_content` does not exist — no migration defines it, so
  // PostgREST rejected the call, `validation` was always null, and the gate
  // below never ran. The function that does exist is `validate_listing`,
  // which returns `{ valid, errors[], sanitized }`.
  //
  // Two details matter and both were wrong before:
  //
  //   * the result fields are `valid` and `errors`, not `is_valid` and
  //     `issues` — reading the old names would have made `!validation.valid`
  //     true for every listing and rejected all of them;
  //   * `p_images` is required by the rules ("at least one image is
  //     required") and has no default, so calling without it would have
  //     failed every listing for the wrong reason.
  //
  // The coordinates are passed for the same reason: the function checks
  // them ("Location coordinates are required") and treats a listing
  // without them as invalid, so calling with six of its eight arguments
  // rejected every listing before it was ever created.
  const { data: validation, error: validationError } = await supabase.rpc(
    "validate_listing",
    {
      p_title: sanitizedTitle,
      p_description: sanitizedDescription || "",
      p_images: coverResult.images,
      p_post_type: body.postType ?? "food",
      p_latitude: body.latitude ?? null,
      p_longitude: body.longitude ?? null,
      p_pickup_address: sanitizedPickupAddress ?? null,
      p_pickup_time: sanitizedPickupTime ?? null,
    },
  );

  if (validationError) {
    // Fail closed. The alternative — logging a warning and continuing — is
    // what made this gate invisible in the first place: the RPC had been
    // failing on every request and creation carried on regardless.
    logger.error("Content validation unavailable", {
      error: validationError.message,
    });
    throw new ServerError("Content validation is unavailable");
  }

  if (validation && validation.valid === false) {
    throw new ValidationError("Content validation failed", validation.errors);
  }

  const classification = await classifyListing({
    title: sanitizedTitle,
    description: sanitizedDescription,
    postType: body.postType,
    categoryMode: body.categoryMode,
  }, predictListingCategory);

  const { data, error } = await writeClient
    .from("posts")
    .insert({
      profile_id: userId,
      post_name: sanitizedTitle,
      post_description: sanitizedDescription,
      images: coverResult.images,
      post_type: classification.postType,
      ...(body.longitude !== undefined && body.latitude !== undefined
        ? { location: `SRID=4326;POINT(${body.longitude} ${body.latitude})` }
        : {}),
      post_address: sanitizedPickupAddress,
      pickup_time: sanitizedPickupTime,
      available_hours: sanitizedPickupTime,
      transportation: body.transportation ? sanitizeHtml(body.transportation) : undefined,
      condition: body.condition ? sanitizeHtml(body.condition) : undefined,
      // A subcategory chosen for the old type may be incompatible with the resolved type.
      category_id: classification.postType === body.postType ? body.categoryId : undefined,
      expires_at: body.expiresAt,
      is_active: classification.postType !== "volunteer",
      metadata: {
        classification: { ...classification, decidedAt: new Date().toISOString() },
        ...(coverResult.cover ? { cover: coverResult.cover } : {}),
      },
    })
    .select()
    .single();

  if (error) {
    logger.error("Failed to create product", new Error(error.message));
    throw error;
  }

  logger.info("Product created", { productId: data.id, userId });

  // 10x cache invalidation — new listing busts list caches
  try {
    cache.clear();
  } catch {
    // ignore cache clear errors
  }

  if (!data.is_active || body.latitude === undefined || body.longitude === undefined) {
    return created(transformProduct(data), ctx);
  }

  try {
    (globalThis as any).EdgeRuntime.waitUntil(
      supabase.functions.invoke("api-v1-notifications", {
        body: {
          route: "trigger/new-listing",
          food_item_id: data.id,
          user_id: userId,
          latitude: body.latitude,
          longitude: body.longitude,
          post_name: data.post_name,
          post_type: data.post_type,
        },
      }).catch((err: unknown) => {
        logger.warn("Failed to trigger new-listing notification", {
          error: err instanceof Error ? err.message : String(err),
        });
      }),
    );
  } catch {
    // (globalThis as any).EdgeRuntime.waitUntil may not be available in all environments
  }

  return created(transformProduct(data), ctx);
}
