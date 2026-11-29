/**
 * Canonical food-waste factors and categories for api-v1-waste.
 *
 * This is the single server-side source of truth for the per-category CO2 and
 * water multipliers. The web client used to carry its own copy and compute the
 * penalty at submit time with hardcoded factors — a static estimate written to
 * the table — which is exactly what this module replaces: the penalty is
 * computed in real time, here, from these factors, and never returned from a
 * stored column.
 *
 * Values are standard USDA/ReFED-style per-pound multipliers (2023 reference
 * year), matching the US waste tracker benchmarks in
 * `public.us_foodwaste_categories`.
 */

export const WASTE_CATEGORIES = [
  "produce",
  "dairy",
  "meat_seafood",
  "bakery",
  "dry_pantry",
  "meals",
  "other",
] as const;

export type WasteCategory = (typeof WASTE_CATEGORIES)[number];

export const WASTE_REASONS = ["expired", "spoiled", "leftover", "overpurchased", "other"] as const;

export type WasteReason = (typeof WASTE_REASONS)[number];

export interface CategoryFactors {
  label: string;
  /** Pounds of CO2e per pound of food discarded */
  co2PerLb: number;
  /** Gallons of water per pound of food discarded */
  waterPerLb: number;
}

export const CATEGORY_FACTORS: Record<WasteCategory, CategoryFactors> = {
  produce: { label: "Produce (Fruits & Veggies)", co2PerLb: 1.4, waterPerLb: 35 },
  dairy: { label: "Dairy & Eggs", co2PerLb: 4.8, waterPerLb: 120 },
  meat_seafood: { label: "Meat & Seafood", co2PerLb: 12.5, waterPerLb: 600 },
  bakery: { label: "Bakery & Bread", co2PerLb: 1.8, waterPerLb: 80 },
  dry_pantry: { label: "Dry Goods & Pantry", co2PerLb: 1.2, waterPerLb: 45 },
  meals: { label: "Prepared Meals", co2PerLb: 3.2, waterPerLb: 150 },
  other: { label: "Other", co2PerLb: 2.0, waterPerLb: 90 },
};

export interface WasteImpact {
  /** Pounds of CO2e — rounded to 0.1 lb */
  co2ImpactLbs: number;
  /** Gallons of water — rounded to the nearest gallon */
  waterImpactGal: number;
}

/**
 * Real-time CO2 & water footprint penalty for a discarded item.
 *
 * Computed from the raw inputs on every call — never read back from a stored
 * column, so the returned penalty always reflects the factors above and the
 * weight as logged, not a snapshot from insert time.
 */
export function computeWasteImpact(category: WasteCategory, weightLbs: number): WasteImpact {
  const factors = CATEGORY_FACTORS[category];
  if (!factors) {
    throw new Error(`Unknown waste category: ${category}`);
  }
  if (!Number.isFinite(weightLbs) || weightLbs < 0) {
    throw new Error(`Invalid waste weight: ${weightLbs}`);
  }
  return {
    co2ImpactLbs: Number((weightLbs * factors.co2PerLb).toFixed(1)),
    waterImpactGal: Math.round(weightLbs * factors.waterPerLb),
  };
}
