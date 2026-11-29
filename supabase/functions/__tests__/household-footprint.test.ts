/**
 * Household footprint — canonical penalty model + aggregation.
 *
 * Pinned against the web food-waste logging model (`src/lib/foodlytics/types.ts`
 * `CATEGORY_METRIC_MAP`): the same per-category multipliers, the same per-entry
 * rounding (CO2 to one decimal in lbs, water to whole gallons). If the two ever
 * disagree, the food-waste logging is wrong — this is the canonical form.
 *
 * These tests are pure unit tests over the shared module: no database, no
 * network, no mocks.
 */

import { assert, assertEquals } from "@std/assert";

import {
  computeEntryPenalty,
  computeHouseholdFootprint,
  FOOD_CATEGORY_PENALTY,
  type FootprintLogEntry,
  resolveCategory,
} from "../_shared/household-footprint.ts";

Deno.test("penalty model: per-category multipliers match the food-waste logging model", () => {
  assertEquals(FOOD_CATEGORY_PENALTY.produce, {
    label: "Produce (Fruits & Veggies)",
    co2PerLb: 1.4,
    waterPerLb: 35,
  });
  assertEquals(FOOD_CATEGORY_PENALTY.dairy, {
    label: "Dairy & Eggs",
    co2PerLb: 4.8,
    waterPerLb: 120,
  });
  assertEquals(FOOD_CATEGORY_PENALTY.meat_seafood, {
    label: "Meat & Seafood",
    co2PerLb: 12.5,
    waterPerLb: 600,
  });
  assertEquals(FOOD_CATEGORY_PENALTY.bakery, {
    label: "Bakery & Bread",
    co2PerLb: 1.8,
    waterPerLb: 80,
  });
  assertEquals(FOOD_CATEGORY_PENALTY.dry_pantry, {
    label: "Dry Goods & Pantry",
    co2PerLb: 1.2,
    waterPerLb: 45,
  });
  assertEquals(FOOD_CATEGORY_PENALTY.meals, {
    label: "Prepared Meals",
    co2PerLb: 3.2,
    waterPerLb: 150,
  });
  assertEquals(FOOD_CATEGORY_PENALTY.other, {
    label: "Other",
    co2PerLb: 2.0,
    waterPerLb: 90,
  });
});

Deno.test("penalty model: unknown and null categories fall back to 'other'", () => {
  assertEquals(resolveCategory("produce"), "produce");
  assertEquals(resolveCategory("not-a-real-category"), "other");
  assertEquals(resolveCategory(null), "other");
  assertEquals(resolveCategory(undefined), "other");
  assertEquals(resolveCategory(""), "other");
});

Deno.test("penalty model: per-entry rounding matches the food-waste logging (1dp CO2, whole-gal water)", () => {
  // 2.5 lbs of produce: 2.5 * 1.4 = 3.5 lbs CO2; 2.5 * 35 = 87.5 gal -> 88 gal.
  const entry = computeEntryPenalty("produce", 2.5, 5, "2026-11-26");
  assertEquals(entry.co2Lbs, 3.5);
  assertEquals(entry.waterGal, 88);

  // Meat: 1.1 lbs * 12.5 = 13.75 -> 13.8 lbs CO2; 1.1 * 600 = 660 gal exactly.
  const meat = computeEntryPenalty("meat_seafood", 1.1, 20, "2026-11-26");
  assertEquals(meat.co2Lbs, 13.8);
  assertEquals(meat.waterGal, 660);

  // Unknown category -> 'other' multiplier (2.0 lbs CO2/lb, 90 gal/lb).
  const unknown = computeEntryPenalty("garbage", 3, 0, "2026-11-26");
  assertEquals(unknown.category, "other");
  assertEquals(unknown.co2Lbs, 6.0);
  assertEquals(unknown.waterGal, 270);

  // Non-positive / non-finite weight is treated as zero, not as NaN.
  assertEquals(computeEntryPenalty("produce", -1, 0, "2026-11-26").co2Lbs, 0);
  assertEquals(computeEntryPenalty("produce", Number.NaN, 0, "2026-11-26").waterGal, 0);
});

Deno.test("aggregation: totals agree with the per-entry rounded values the dashboard shows", () => {
  const entries: FootprintLogEntry[] = [
    { category: "produce", weightLbs: 2.5, costUsd: 5, discardDate: "2026-11-20" },
    { category: "dairy", weightLbs: 1.0, costUsd: 4, discardDate: "2026-11-20" },
    { category: "meat_seafood", weightLbs: 1.1, costUsd: 20, discardDate: "2026-11-25" },
    { category: "unknown-category", weightLbs: 3.0, costUsd: 0, discardDate: "2026-11-25" },
  ];

  const footprint = computeHouseholdFootprint(entries);

  // Per-entry rounded penalties: produce 3.5/88, dairy 4.8/120, meat 13.8/660, other 6.0/270.
  assertEquals(footprint.totals.entryCount, 4);
  assertEquals(footprint.totals.weightLbs, 7.6);
  assertEquals(footprint.totals.costUsd, 29);
  assertEquals(footprint.totals.co2Lbs, 28.1);
  assertEquals(footprint.totals.waterGal, 1138);

  // Per-category breakdown: meat_seafood first (highest CO2).
  assertEquals(footprint.byCategory[0].category, "meat_seafood");
  assertEquals(footprint.byCategory.length, 4);
  const meat = footprint.byCategory.find((c) => c.category === "meat_seafood");
  assert(meat, "meat_seafood breakdown present");
  assertEquals(meat.entryCount, 1);
  assertEquals(meat.weightLbs, 1.1);
  assertEquals(meat.co2Lbs, 13.8);
  assertEquals(meat.waterGal, 660);

  // Daily series, ascending by date.
  assertEquals(footprint.daily.map((d) => d.date), ["2026-11-20", "2026-11-25"]);
  assertEquals(footprint.daily[0].entryCount, 2);
  assertEquals(footprint.daily[0].weightLbs, 3.5);
  assertEquals(footprint.daily[0].co2Lbs, 8.3);
  assertEquals(footprint.daily[0].waterGal, 208);
  assertEquals(footprint.daily[1].entryCount, 2);
  assertEquals(footprint.daily[1].weightLbs, 4.1);
  assertEquals(footprint.daily[1].co2Lbs, 19.8);
  assertEquals(footprint.daily[1].waterGal, 930);

  // Weight sum must equal the sum of the parts (consistency).
  const weightByCat = footprint.byCategory.reduce((sum, c) => sum + c.weightLbs, 0);
  assertEquals(Math.round(weightByCat * 100) / 100, footprint.totals.weightLbs);
});

Deno.test("aggregation: an empty household yields a zeroed footprint, not an error", () => {
  const footprint = computeHouseholdFootprint([]);
  assertEquals(footprint.totals, {
    entryCount: 0,
    weightLbs: 0,
    costUsd: 0,
    co2Lbs: 0,
    waterGal: 0,
  });
  assertEquals(footprint.byCategory, []);
  assertEquals(footprint.daily, []);
});

Deno.test("aggregation: daily series is ascending and stable across duplicate dates", () => {
  const entries: FootprintLogEntry[] = [
    { category: "produce", weightLbs: 1, costUsd: 0, discardDate: "2026-11-25" },
    { category: "produce", weightLbs: 2, costUsd: 0, discardDate: "2026-11-25" },
    { category: "dairy", weightLbs: 1, costUsd: 0, discardDate: "2026-11-22" },
  ];
  const footprint = computeHouseholdFootprint(entries);
  assertEquals(footprint.daily.map((d) => d.date), ["2026-11-22", "2026-11-25"]);
  const nov25 = footprint.daily.find((d) => d.date === "2026-11-25");
  assert(nov25, "2026-11-25 present");
  assertEquals(nov25.entryCount, 2);
  assertEquals(nov25.weightLbs, 3);
  assertEquals(nov25.co2Lbs, 4.2);
});
