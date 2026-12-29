/**
 * donor-impact — unit tests for the canonical per-item estimate.
 *
 * Pins the formula (shares × 3 meals, × 4 kg CO2e, × 2 kg food), the zero
 * state, the defensive clamps, and the methodology block's invariants
 * (formulas stated, assumptions present, not-medical-claim flag set).
 */

import { assertEquals } from "@std/assert";

import {
  CO2E_KG_PER_SHARED_ITEM,
  computeDonorImpact,
  DONOR_IMPACT_METHODOLOGY,
  FOOD_KG_PER_SHARED_ITEM,
  MEALS_PER_SHARED_ITEM,
} from "../_shared/donor-impact.ts";

Deno.test("donor-impact: totals follow the pinned per-item factors", () => {
  const impact = computeDonorImpact(10);
  assertEquals(impact.sharesArranged, 10);
  assertEquals(impact.mealsRescued, 10 * MEALS_PER_SHARED_ITEM);
  assertEquals(impact.co2eKg, 10 * CO2E_KG_PER_SHARED_ITEM);
  assertEquals(impact.foodSavedKg, 10 * FOOD_KG_PER_SHARED_ITEM);
  // Exact values, pinned so a factor change is a visible test failure.
  assertEquals(impact.mealsRescued, 30);
  assertEquals(impact.co2eKg, 40);
  assertEquals(impact.foodSavedKg, 20);
});

Deno.test("donor-impact: zero shares produce zeros, not an error", () => {
  const impact = computeDonorImpact(0);
  assertEquals(impact, {
    sharesArranged: 0,
    mealsRescued: 0,
    co2eKg: 0,
    foodSavedKg: 0,
  });
});

Deno.test("donor-impact: negative, fractional, and non-finite counts clamp safely", () => {
  assertEquals(computeDonorImpact(-5).sharesArranged, 0);
  assertEquals(computeDonorImpact(-5).mealsRescued, 0);
  assertEquals(computeDonorImpact(3.7).sharesArranged, 3);
  assertEquals(computeDonorImpact(Number.NaN).sharesArranged, 0);
  assertEquals(computeDonorImpact(Number.POSITIVE_INFINITY).sharesArranged, 0);
});

Deno.test("donor-impact: methodology block states formulas, assumptions, and the not-medical flag", () => {
  assertEquals(DONOR_IMPACT_METHODOLOGY.notMedicalClaim, true);
  assertEquals(DONOR_IMPACT_METHODOLOGY.basis, "arranged_shares");
  assertEquals(
    DONOR_IMPACT_METHODOLOGY.formulas.mealsRescued,
    `sharesArranged × ${MEALS_PER_SHARED_ITEM}`,
  );
  assertEquals(
    DONOR_IMPACT_METHODOLOGY.formulas.co2eKg,
    `sharesArranged × ${CO2E_KG_PER_SHARED_ITEM}`,
  );
  assertEquals(
    DONOR_IMPACT_METHODOLOGY.formulas.foodSavedKg,
    `sharesArranged × ${FOOD_KG_PER_SHARED_ITEM}`,
  );
  assertEquals(DONOR_IMPACT_METHODOLOGY.assumptions.length >= 1, true);
  assertEquals(DONOR_IMPACT_METHODOLOGY.caveats.length >= 1, true);
  // Every caveat must be a non-empty string — no blank disclaimers.
  for (const caveat of DONOR_IMPACT_METHODOLOGY.caveats) {
    assertEquals(typeof caveat, "string");
    assertEquals(caveat.length > 0, true);
  }
});
