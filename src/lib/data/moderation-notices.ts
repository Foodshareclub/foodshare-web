/**
 * Listing moderation notices — the DSA Art. 17 / AI-Act Art. 50 read leg.
 *
 * The owner-facing surfaces (/my-posts, /user-listings) render the notice for
 * their own restricted listings from the owner-scoped RPC
 * `get_listing_moderation_notices` (backend migration
 * 20261216050000_listing_moderation_notices.sql). The RPC is fail-closed for
 * non-owned posts — the owner branch is enforced inside the function, so a
 * request that mixes owned and unowned ids simply returns the owned subset.
 *
 * Degradation is deliberate: a notice is transparency UX over a listing the
 * owner already sees; an RPC failure must not take the page down (the same
 * "degrade, don't throw" posture as the product rating on the detail page).
 */

import { createClient } from "@/lib/supabase/server";

/** One statement bundle per restricted listing (the RPC's latest row). */
export interface ListingModerationNotice {
  post_id: number;
  action_id: string;
  action_type: string;
  source: string;
  /** AI-Act Art. 50 hook: source='ai_auto_action' (the tiering trigger). */
  ai_assisted: boolean;
  statement_of_reasons: string;
  rule_cited: string | null;
  evidence_category: string | null;
  acted_at: string;
}

/**
 * The notices for the caller's own posts. Empty list for an empty input,
 * an RPC error, or no session — the caller renders no notice, never an error.
 */
export async function getListingModerationNotices(
  postIds: number[],
): Promise<ListingModerationNotice[]> {
  if (postIds.length === 0) return [];

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc(
      "get_listing_moderation_notices",
      {
        p_post_ids: postIds,
      },
    );
    if (error) return [];
    return (data ?? []) as ListingModerationNotice[];
  } catch {
    return [];
  }
}

/** Keyed view for the client components (one lookup per card, no find()). */
export function indexNoticesByPost(
  notices: ListingModerationNotice[],
): Record<number, ListingModerationNotice> {
  const index: Record<number, ListingModerationNotice> = {};
  for (const notice of notices) {
    index[notice.post_id] = notice;
  }
  return index;
}
