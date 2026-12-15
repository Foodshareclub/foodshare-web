/**
 * Reviews Read Handler (GET)
 *
 * Cached user/post review listing with cursor pagination.
 * Exchange mode (roomId set, t_a34aa808): blind-reveal pairwise listing —
 * uncached, auth-required, RLS-filtered (author's own row + counterpart's
 * row only once revealed).
 * Extracted from `api-v1-reviews/index.ts`.
 */

import { type HandlerContext, ok, paginated } from "../../../_shared/api-handler.ts";
import { logger } from "../../../_shared/logger.ts";
import { ValidationError } from "../../../_shared/errors.ts";
import { cache, CACHE_KEYS, CACHE_TTLS } from "../../../_shared/cache.ts";
import type { QueryParams } from "../schemas.ts";
import { transformExchangeReview, transformReview } from "../transformers.ts";

/**
 * Get reviews for a user, post, or exchange room
 */
export async function getReviews(
  ctx: HandlerContext<unknown, QueryParams>,
): Promise<Response> {
  const { supabase, userId: authUserId, query } = ctx;

  if (query.roomId) {
    return getExchangeReviews(ctx, query.roomId);
  }

  // When userId is supplied from query, only use it if the authenticated
  // user is authorized to view another user's reviews. If no user is
  // authenticated, ignore the query userId (it could be spoofed).
  const effectiveUserId = query.userId && authUserId && query.userId === authUserId
    ? query.userId
    : authUserId;

  const limit = Math.min(parseInt(query.limit || "20"), 50);
  const cursor = query.cursor;

  // Check cache for user review queries (most common pattern)
  if (effectiveUserId && !cursor) {
    const cacheKey = CACHE_KEYS.reviews(effectiveUserId, limit);
    const cached = cache.get(cacheKey);
    if (cached) {
      return ok(cached, ctx);
    }
  }

  let dbQuery = supabase
    .from("reviews")
    .select(
      `
      id,
      profile_id,
      post_id,
      reviewed_rating,
      feedback,
      created_at
    `,
      { count: "exact" },
    )
    .order("created_at", { ascending: false })
    .limit(limit + 1);

  if (effectiveUserId) {
    // profile_id = reviewer: this endpoint serves "reviews the user WROTE".
    // Reviews the user RECEIVED are a different surface (the client queries
    // them via posts.profile_id); do not "symmetrize" this filter.
    dbQuery = dbQuery.eq("profile_id", effectiveUserId);
  }

  if (query.postId) {
    dbQuery = dbQuery.eq("post_id", parseInt(query.postId));
  }

  if (cursor) {
    dbQuery = dbQuery.lt("created_at", cursor);
  }

  const { data, error, count } = await dbQuery;

  if (error) {
    logger.error("Failed to get reviews", { error: error.message });
    throw new Error(error.message);
  }

  const items = data || [];
  const hasMore = items.length > limit;
  const resultItems = hasMore ? items.slice(0, -1) : items;

  // Cache user review results (first page only, no cursor)
  if (effectiveUserId && !cursor) {
    const cacheKey = CACHE_KEYS.reviews(effectiveUserId, limit);
    cache.set(cacheKey, {
      items: resultItems.map(transformReview),
      total: count || resultItems.length,
    }, CACHE_TTLS.reviews);
  }

  return paginated(
    resultItems.map(transformReview),
    ctx,
    {
      offset: 0,
      limit,
      total: count || resultItems.length,
    },
  );
}

/**
 * Exchange mode (blind reveal, t_a34aa808).
 *
 * RLS is the blindness enforcement: the SELECT policy returns the caller's
 * own row always and the counterpart's row only once revealed, so this
 * branch needs no visibility filter of its own. Uncached on purpose — a
 * cached blind state would outlive the reveal (or the window expiry) and
 * the room has at most two rows anyway.
 *
 * The route is requireAuth:false (public listing endpoint), so auth is
 * enforced here: exchange reviews are pairwise-private and meaningless
 * without auth.uid().
 */
async function getExchangeReviews(
  ctx: HandlerContext<unknown, QueryParams>,
  roomId: string,
): Promise<Response> {
  const { supabase, userId: authUserId } = ctx;

  if (!authUserId) {
    throw new ValidationError("Authentication required");
  }

  const { data, error } = await supabase
    .from("exchange_reviews")
    .select("id, room_id, reviewer_id, reviewee_id, rating, feedback, created_at")
    .eq("room_id", roomId)
    .order("created_at", { ascending: true });

  if (error) {
    logger.error("Failed to get exchange reviews", { error: error.message });
    throw new Error(error.message);
  }

  // Reveal state for the UI ("waiting for counterpart" vs "revealed").
  // SECURITY DEFINER helper; anon-safe, participant-scoped by policy.
  const { data: revealedData } = await supabase.rpc("exchange_review_is_revealed", {
    p_room_id: roomId,
  });

  const items = (data || []).map((row) =>
    transformExchangeReview(row as Record<string, unknown>, revealedData === true)
  );

  return ok({ items, revealed: revealedData === true }, ctx);
}
