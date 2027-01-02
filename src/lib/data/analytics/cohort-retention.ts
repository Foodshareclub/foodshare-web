import { requireAdmin } from "@/lib/data/admin-check";
import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import type { CohortRetentionState } from "./types";

// ============================================================================
// Weekly Cohort Retention (backend t_4c54a967, migration 20261223000000)
// ============================================================================

/**
 * Minimum signup count before a week is evaluable for the retention surface.
 * Mirrors metrics.cohort_retention_min_cohort() from backend migration
 * 20261223000000 (provisional constant, service_role only). The metrics
 * schema is not PostgREST-exposed, so the web cannot read the constant
 * itself — keep this value in sync with the backend migration.
 */
const COHORT_RETENTION_MIN_COHORT = 5;

function toFiniteNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Latest evaluable weekly cohort-retention state for the admin dashboard.
 *
 * Read path: the metrics schema is not PostgREST-exposed and
 * metrics.weekly_cohort_retention is service_role-only, so the read goes
 * through the public alert-state RPC cohort_retention_drop_state(p_min_cohort)
 * on the service-role client (house pattern, backend migration
 * 20261217121000). The RPC evaluates the 'all' cross-channel row only.
 *
 * The RPC is fail-open by design: zero rows when there is no evaluable week,
 * no baseline, or the latest evaluable week is stale (>2 weeks). That is a
 * legitimate "nothing to show" — null, not an error.
 */
export async function getCohortRetentionState(): Promise<ServerActionResult<CohortRetentionState | null>> {
  // Aggregate-only funnel data behind an admin-only surface; requireAdmin
  // throws for non-admins (same contract as the rest of this file).
  await requireAdmin();

  const supabase = createAdminClient();

  const { data, error } = await supabase.rpc("cohort_retention_drop_state", {
    p_min_cohort: COHORT_RETENTION_MIN_COHORT,
  });

  if (error) {
    return serverActionError("Analytics unavailable: cohort retention failed to load", "DATABASE_ERROR");
  }

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  if (rows.length === 0) {
    return serverActionSuccess(null);
  }

  const row = rows[0];
  const cohortWeek = typeof row.cohort_week === "string" ? row.cohort_week : null;
  const signups = toFiniteNumber(row.signups);
  const firstClaims = toFiniteNumber(row.first_claims);
  const firstClaimRate = toFiniteNumber(row.first_claim_rate);
  const baselineRate = toFiniteNumber(row.baseline_rate);
  const baselineWeeks = toFiniteNumber(row.baseline_weeks);
  const minCohort = toFiniteNumber(row.min_cohort);

  if (cohortWeek === null || signups === null || firstClaims === null || firstClaimRate === null) {
    // The RPC contract (RETURNS TABLE, 7 fixed columns) was violated —
    // surface it instead of rendering a half-parsed row.
    return serverActionError("Analytics unavailable: cohort retention returned an unexpected row", "DATABASE_ERROR");
  }

  return serverActionSuccess({
    cohortWeek,
    signups,
    firstClaims,
    firstClaimRate,
    baselineRate: baselineRate ?? 0,
    baselineWeeks: baselineWeeks ?? 0,
    minCohort: minCohort ?? COHORT_RETENTION_MIN_COHORT,
  });
}
