/**
 * Reviews Write Handler (POST)
 *
 * Two modes:
 *  - post mode (legacy): self-review guard, duplicate detection, rating
 *    rollup note, cache invalidation — unchanged.
 *  - exchange mode (roomId set, t_a34aa808): blind-reveal pairwise review.
 *    The reviewee is DERIVED from the room's participants (never trusted
 *    from the client). Blindness is enforced below RLS: the row is private
 *    until both sides submit or the 72h window expires
 *    (exchange_review_is_revealed), and no notification fires here — a
 *    "you got a review" ping would leak the existence of a blind review.
 * Extracted from `api-v1-reviews/index.ts` — post mode has no logic changes.
 */

import { created, type HandlerContext } from "../../../_shared/api-handler.ts";
import { ConflictError, NotFoundError, ValidationError } from "../../../_shared/errors.ts";
import { logger } from "../../../_shared/logger.ts";
import { ERROR_MESSAGES } from "../../../_shared/validation-rules.ts";
import { cache, CACHE_KEYS } from "../../../_shared/cache.ts";
import type { SubmitReviewBody } from "../schemas.ts";
import { transformExchangeReview, transformReview } from "../transformers.ts";

/**
 * Submit a review
 */
export async function submitReview(
  ctx: HandlerContext<SubmitReviewBody>,
): Promise<Response> {
  const { supabase, userId, body } = ctx;

  if (!userId) {
    throw new ValidationError("Authentication required");
  }

  if (body.roomId) {
    return submitExchangeReview(ctx, body, body.roomId);
  }

  // Post mode: the schema guarantees revieweeId + postId are present.
  const revieweeId = body.revieweeId as string;
  const postId = body.postId as number;

  // Prevent self-review
  if (revieweeId === userId) {
    throw new ValidationError(ERROR_MESSAGES.cannotReviewSelf);
  }

  // Check for existing review (unique constraint: reviewer + post)
  const { data: existing } = await supabase
    .from("reviews")
    .select("id")
    .eq("profile_id", userId)
    .eq("post_id", postId)
    .single();

  if (existing) {
    throw new ConflictError(ERROR_MESSAGES.alreadyReviewed);
  }

  // Insert review (profile_id = reviewer, RLS enforces profile_id = auth.uid())
  const { data, error } = await supabase
    .from("reviews")
    .insert({
      profile_id: userId,
      post_id: postId,
      reviewed_rating: body.rating,
      feedback: body.feedback || "",
    })
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new ConflictError("You have already reviewed this exchange");
    }
    logger.error("Failed to submit review", { error: error.message });
    throw new Error(error.message);
  }

  // The reviewee's rating is *not* denormalised onto `profiles` here.
  //
  // This used to read every `reviewed_rating` for the reviewee, average them in
  // Node, and write the result to `profiles.rating_count` and
  // `profiles.rating_average`. Neither column exists and never did, so the
  // UPDATE was rejected by PostgREST and the error was not read — the block did
  // nothing except make a full table read per review submission. It was also
  // wrong on its own terms: `aggregateRating` has to describe every review, and
  // Google treats a rating that quietly excludes the worst ones as a
  // manual-action risk.
  //
  // `20261008000000_post_rating_aggregate.sql` replaces it with
  // `get_post_rating`, which computes the true mean and the population size in
  // the database over every *rated* review, and which the JSON-LD path reads.
  // The comment the old block carried — "ideally handled by database trigger" —
  // described a trigger that was never written.

  // Invalidate the reviewer's review-list cache. This endpoint serves
  // "reviews I wrote" (profile_id = reviewer), so a new review changes the
  // REVIEWER's list — invalidating the reviewee's key (the old code) dropped
  // a cache that did not change and left the changed one stale.
  cache.delete(CACHE_KEYS.reviews(userId, 20));
  cache.delete(CACHE_KEYS.reviews(userId, 50));

  logger.info("Review submitted", {
    reviewId: data.id,
    reviewerId: userId,
    revieweeId,
    postId,
    rating: body.rating,
  });

  return created(transformReview(data), ctx);
}

/**
 * Exchange mode (blind reveal, t_a34aa808).
 *
 * The reviewee is derived from the room row — the client never names the
 * target, so a compromised client cannot aim a review at a stranger. RLS
 * (migration 20261215220000) enforces the same pair invariant plus
 * reviewer = auth.uid(); the duplicate guard below mirrors the
 * (room_id, reviewer_id) unique constraint for a clean 409 instead of a
 * raw 23505.
 *
 * No cache invalidation: exchange reviews are never cached (the GET
 * roomId branch reads through), and no notification: see the file header.
 */
async function submitExchangeReview(
  ctx: HandlerContext<SubmitReviewBody>,
  body: SubmitReviewBody,
  roomId: string,
): Promise<Response> {
  const { supabase, userId } = ctx;

  // Read the room as the caller (RLS: participants only). If the caller is
  // not a participant this returns no row -> 404, which also avoids leaking
  // whether a given room id exists.
  const { data: room, error: roomError } = await supabase
    .from("rooms")
    .select("sharer, requester")
    .eq("id", roomId)
    .single();

  if (roomError || !room) {
    throw new NotFoundError("Room", roomId);
  }

  const revieweeId = room.sharer === userId ? room.requester : room.sharer;

  // Duplicate guard (unique constraint: room + reviewer).
  const { data: existing } = await supabase
    .from("exchange_reviews")
    .select("id")
    .eq("room_id", roomId)
    .eq("reviewer_id", userId)
    .maybeSingle();

  if (existing) {
    throw new ConflictError("You have already reviewed this exchange");
  }

  const { data, error } = await supabase
    .from("exchange_reviews")
    .insert({
      room_id: roomId,
      reviewer_id: userId,
      reviewee_id: revieweeId,
      rating: body.rating,
      feedback: body.feedback || "",
    })
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      throw new ConflictError("You have already reviewed this exchange");
    }
    // RLS pair violation (e.g. a race where the room changed participants)
    // surfaces as 42501 — map it to a clean 403 rather than a 500.
    if (error.code === "42501") {
      throw new ValidationError("You cannot review this exchange");
    }
    logger.error("Failed to submit exchange review", { error: error.message });
    throw new Error(error.message);
  }

  logger.info("Exchange review submitted (blind)", {
    reviewId: data.id,
    roomId,
    reviewerId: userId,
    rating: body.rating,
  });

  // The response tells the AUTHOR only. Whether the counterpart has also
  // submitted is deliberately not revealed here — that is the blind part.
  return created(transformExchangeReview(data), ctx);
}
