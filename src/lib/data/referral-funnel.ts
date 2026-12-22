/**
 * Referral funnel data layer (t_b4ba9978).
 *
 * Admin-guarded aggregation over the `user_events` referral sink plus the
 * canonical arranged-share records (`posts`). `user_events` is owner-read
 * RLS, so the aggregation reads through the service-role admin client —
 * same discipline as the rest of this directory. The summary itself is
 * PII-free (counts, hash-prefix ref codes, variant labels); see
 * `referral-funnel.ts` for the counting rules.
 */

import { requireAdmin } from "@/lib/data/admin-check";
import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { REFERRAL_EVENT_FIRST_CLAIM, REFERRAL_EVENT_INVITE_SENT, REFERRAL_EVENT_SIGNUP } from "@/lib/referral";
import { summarizeReferralFunnel } from "@/lib/referral-funnel";
import type { ReferralFunnelEventRow, ReferralFunnelSummary } from "@/lib/referral-funnel";
import { createAdminClient } from "@/lib/supabase/admin";

const REFERRAL_EVENT_TYPES = [REFERRAL_EVENT_INVITE_SENT, REFERRAL_EVENT_SIGNUP, REFERRAL_EVENT_FIRST_CLAIM];
const DEFAULT_WINDOW_DAYS = 90;
const MAX_WINDOW_DAYS = 365;
/** Chunk size for the `.in()` cohort query — keeps the PostgREST URL bounded. */
const COHORT_CHUNK = 400;

export async function getReferralFunnel(days?: number): Promise<ServerActionResult<ReferralFunnelSummary>> {
  try {
    await requireAdmin();

    const windowDays = Math.min(Math.max(Math.trunc(days ?? DEFAULT_WINDOW_DAYS), 1), MAX_WINDOW_DAYS);
    const since = new Date(Date.now() - windowDays * 24 * 3600 * 1000).toISOString();

    const supabase = createAdminClient();
    const { data: eventRows, error: eventsError } = await supabase
      .from("user_events")
      .select("user_id, event_type, event_data, created_at")
      .in("event_type", REFERRAL_EVENT_TYPES)
      .gte("created_at", since);

    if (eventsError) {
      console.error("Failed to fetch referral events:", eventsError.message);
      return serverActionError(eventsError.message, "DATABASE_ERROR");
    }

    const events = (eventRows ?? []) as ReferralFunnelEventRow[];

    // Canonical first-claim source: referred users with an arranged share.
    // Claims happen app-side via the `arrange_post` RPC, so `posts` is the
    // record of truth until an app-side `referral_first_claim` emission
    // ships; the aggregator unions both sources.
    const referredUserIds = [
      ...new Set(events.filter((e) => e.event_type === REFERRAL_EVENT_SIGNUP).map((e) => e.user_id)),
    ];
    const arrangedClaimerIds = new Set<string>();
    for (let i = 0; i < referredUserIds.length; i += COHORT_CHUNK) {
      const chunk = referredUserIds.slice(i, i + COHORT_CHUNK);
      const { data: arrangedRows, error: arrangedError } = await supabase
        .from("posts")
        .select("post_arranged_to")
        .in("post_arranged_to", chunk)
        .eq("is_arranged", true);
      if (arrangedError) {
        console.error("Failed to fetch arranged shares for referral cohort:", arrangedError.message);
        return serverActionError(arrangedError.message, "DATABASE_ERROR");
      }
      for (const row of arrangedRows ?? []) {
        if (row.post_arranged_to) arrangedClaimerIds.add(row.post_arranged_to as string);
      }
    }

    return serverActionSuccess(summarizeReferralFunnel(events, arrangedClaimerIds, windowDays));
  } catch (error) {
    console.error("Failed to fetch referral funnel:", error);
    return serverActionError("Failed to load referral funnel", "INTERNAL_ERROR");
  }
}
