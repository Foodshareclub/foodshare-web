/**
 * Review Transformers
 *
 * DB row → API shape mapping.
 * Extracted from `api-v1-reviews/index.ts` — no changes.
 */

export function transformReview(data: Record<string, unknown>) {
  return {
    id: data.id,
    revieweeId: data.profile_id,
    postId: data.post_id,
    reviewerId: data.profile_id,
    rating: data.reviewed_rating,
    feedback: data.feedback,
    createdAt: data.created_at,
  };
}

/**
 * exchange_reviews row → API shape (t_a34aa808).
 *
 * Rows reaching this transformer have already passed RLS: the author sees
 * their own row; the counterpart sees it only once revealed. `revealed`
 * is computed by the caller from exchange_review_is_revealed for the
 * room, never inferred from row presence.
 */
export function transformExchangeReview(
  data: Record<string, unknown>,
  revealed?: boolean,
) {
  return {
    id: data.id,
    roomId: data.room_id,
    reviewerId: data.reviewer_id,
    revieweeId: data.reviewee_id,
    rating: data.rating,
    feedback: data.feedback,
    createdAt: data.created_at,
    ...(revealed === undefined ? {} : { revealed }),
  };
}
