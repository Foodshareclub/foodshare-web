/**
 * Donor impact route handlers.
 *
 * GET / — the caller's own per-donor impact summary: meals rescued, CO2e
 * avoided, and food saved from waste, computed from the donor's arranged
 * shares (claims).
 *
 * A "claim" in this platform is an arranged share: a donor's post that a
 * recipient arranged (`posts.is_arranged = true`, set by the arrange/complete
 * flow and reset by cancellation). The summary counts the caller's arranged
 * `food` posts and applies the canonical per-item convention pinned in
 * `_shared/donor-impact.ts` — the same factors the baseline profile RPC has
 * always used (~3 meals, ~4 kg CO2e, ~2 kg food per shared item). Donation
 * posts carry no numeric weight (only free-text `quantity`), so a per-pound
 * estimate would require inventing weights; the per-item convention is the
 * repo's existing donor-impact form and is stated, with its assumptions, in
 * every response.
 *
 * The count runs against the user-scoped client, so RLS applies and a caller
 * can only ever compute their own summary — there is no profile_id parameter
 * and no way to read another donor's numbers. A donor with no arranged shares
 * gets zeros (not a 404): an empty history is a valid state.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { computeDonorImpact, DONOR_IMPACT_METHODOLOGY } from "../../_shared/donor-impact.ts";
import { DatabaseError, ValidationError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { SERVICE } from "./config.ts";

const VERSION = "1.0.0";

export async function handleGet(ctx: HandlerContext): Promise<Response> {
  const { supabase, userId } = ctx;

  if (!userId) {
    throw new ValidationError("Authentication required");
  }

  // Count the caller's arranged food posts — the platform's claim records.
  // The user-scoped client keeps RLS in force; the filter is always the
  // caller's own profile_id.
  const { count, error } = await supabase
    .from("posts")
    .select("id", { count: "exact", head: true })
    .eq("profile_id", userId)
    .eq("post_type", "food")
    .eq("is_arranged", true);

  if (error) {
    logger.error("donor-impact: arranged-share count failed", { error });
    throw new DatabaseError("Unable to read donation shares");
  }

  const sharesArranged = count ?? 0;
  const impact = computeDonorImpact(sharesArranged);

  return ok(
    {
      service: SERVICE,
      version: VERSION,
      generatedAt: new Date().toISOString(),
      totals: impact,
      methodology: DONOR_IMPACT_METHODOLOGY,
    },
    ctx,
  );
}
