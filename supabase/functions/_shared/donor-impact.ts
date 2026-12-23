/**
 * Donor impact — canonical donation→impact estimate for the per-donor summary.
 *
 * A "claim" in this platform is an arranged share: a donor's post that a
 * recipient arranged (`posts.is_arranged = true`, set by the arrange/complete
 * flow and reset by cancellation). The impact summary counts those arranged
 * shares and applies the platform's existing per-item convention.
 *
 * ## Why per-item, not per-weight
 *
 * The canonical waste-side penalty model (`household-footprint.ts`) is
 * CO2e-per-pound per category — but donation posts carry no weight: `posts`
 * has a free-text `quantity` column ("3 portions", "1 bag") and no numeric
 * weight field, and no migration has ever added one. A per-pound estimate
 * would require inventing weights. The repo's existing donor-impact convention
 * — the impact block in the baseline `get_bff_profile_data` RPC — is
 * per-item: ~3 meals, ~4 kg CO2e, ~2 kg of food per shared item. Those three
 * constants are pinned here as the canonical form so every surface computes
 * the same numbers, and the numbers are derived on every request, never
 * stored.
 *
 * ## Rules pinned here
 *
 *   1. The estimate is per arranged share. One arranged share counts as one
 *      shared item regardless of its free-text quantity.
 *   2. Unknown/zero shares produce zeros — an empty donor history is a valid
 *      state, not an error.
 *   3. The output always carries the methodology (formula, assumptions,
 *      caveats) and an explicit `notMedicalClaim` flag: these are environmental
 *      estimates, never nutritional, medical, or health advice.
 *
 * The module is deliberately dependency-free (no supabase imports) so the
 * estimate is unit-testable in isolation and reusable by any surface.
 *
 * @module donor-impact
 */

/** Meals estimated per arranged share (baseline `get_bff_profile_data` convention). */
export const MEALS_PER_SHARED_ITEM = 3;
/** kg CO2e estimated avoided per arranged share (same convention). */
export const CO2E_KG_PER_SHARED_ITEM = 4;
/** kg of food estimated saved from waste per arranged share (same convention). */
export const FOOD_KG_PER_SHARED_ITEM = 2;

export interface DonorImpactTotals {
  /** Arranged shares (claims) attributed to the donor. */
  sharesArranged: number;
  /** Estimated meals rescued — `sharesArranged × 3`. */
  mealsRescued: number;
  /** Estimated kg CO2e avoided — `sharesArranged × 4`. */
  co2eKg: number;
  /** Estimated kg of food saved from waste — `sharesArranged × 2`. */
  foodSavedKg: number;
}

export interface DonorImpactMethodology {
  /** Machine-readable version of this methodology block. */
  version: string;
  /** The basis of the estimate. */
  basis: string;
  /** The formulas, stated exactly. */
  formulas: {
    mealsRescued: string;
    co2eKg: string;
    foodSavedKg: string;
  };
  /** Assumptions the numbers rest on — stated, not implied. */
  assumptions: string[];
  /** Caveats a reader must see before trusting the numbers. */
  caveats: string[];
  /** These figures are environmental estimates, never a medical/health claim. */
  notMedicalClaim: true;
}

export const DONOR_IMPACT_METHODOLOGY_VERSION = "2026-12-21";

export const DONOR_IMPACT_METHODOLOGY: DonorImpactMethodology = {
  version: DONOR_IMPACT_METHODOLOGY_VERSION,
  basis: "arranged_shares",
  formulas: {
    mealsRescued: `sharesArranged × ${MEALS_PER_SHARED_ITEM}`,
    co2eKg: `sharesArranged × ${CO2E_KG_PER_SHARED_ITEM}`,
    foodSavedKg: `sharesArranged × ${FOOD_KG_PER_SHARED_ITEM}`,
  },
  assumptions: [
    "One arranged share (a claimed donation post) counts as one shared food item.",
    "Per-item factors: 3 meals rescued, 4 kg CO2e avoided, 2 kg of food saved from waste.",
    "The factors are platform planning estimates, not measurements of any specific donation.",
  ],
  caveats: [
    "These are estimates derived from share counts, not weighed or verified food quantities.",
    "Actual meals, emissions, and food saved vary with what was shared and where it went.",
    "Cancelled arrangements are not counted; only shares that reached the arranged state are.",
  ],
  notMedicalClaim: true,
};

/**
 * Compute a donor's impact totals from their arranged-share count.
 *
 * The factors are integers, so the totals are exact — no rounding needed.
 * A negative or non-finite count is treated as zero (a broken count must not
 * produce negative "impact").
 */
export function computeDonorImpact(sharesArranged: number): DonorImpactTotals {
  const shares = Number.isFinite(sharesArranged) && sharesArranged > 0
    ? Math.floor(sharesArranged)
    : 0;
  return {
    sharesArranged: shares,
    mealsRescued: shares * MEALS_PER_SHARED_ITEM,
    co2eKg: shares * CO2E_KG_PER_SHARED_ITEM,
    foodSavedKg: shares * FOOD_KG_PER_SHARED_ITEM,
  };
}
