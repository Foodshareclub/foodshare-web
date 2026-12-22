"use server";

/**
 * Referral funnel server action (t_b4ba9978).
 *
 * Client components import from here instead of @/lib/data/referral-funnel
 * directly — same architecture rule as analytics-data.ts. Kept in its own
 * file because analytics-data.ts is a shared hot spot on sibling cards.
 */

import { getReferralFunnel } from "@/lib/data/referral-funnel";
import type { ServerActionResult } from "@/lib/errors";
import type { ReferralFunnelSummary } from "@/lib/referral-funnel";

export async function fetchReferralFunnel(days?: number): Promise<ServerActionResult<ReferralFunnelSummary>> {
  return getReferralFunnel(days);
}
