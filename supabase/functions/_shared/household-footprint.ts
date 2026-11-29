/**
 * Household footprint — canonical CO2 & water penalty model + aggregation.
 *
 * This is the backend-side canonical form of the real-time penalty model the
 * food-waste logging uses (the web dashboard computes per-entry penalties from
 * the same per-category multipliers). It exists so that the footprint is
 * computed the same way no matter which client surfaces it, and so the numbers
 * in the response are derived, never stored.
 *
 * Two rules are pinned here and nowhere else:
 *
 *   1. Per-entry rounding matches the food-waste logging model: CO2 is rounded
 *      to one decimal in pounds, water to whole gallons. Summing rounded
 *      per-entry values — not raw per-entry values — is what makes the
 *      aggregate agree with the entries the dashboard shows.
 *   2. A category the map does not recognise (unknown or null) falls back to
 *      "other". The model has a catch-all on purpose: the log form stores
 *      category as free text, and a log that cannot be classified is still
 *      a log.
 *
 * The module is deliberately dependency-free (no supabase imports) so the
 * penalty model and aggregation are unit-testable in isolation and can be
 * reused by any client that needs the same numbers.
 *
 * @module household-footprint
 */

export type FoodCategory =
  | "produce"
  | "dairy"
  | "meat_seafood"
  | "bakery"
  | "dry_pantry"
  | "meals"
  | "other";

export interface CategoryPenalty {
  label: string;
  /** lbs of CO2e per lb of food */
  co2PerLb: number;
  /** gallons of water per lb of food */
  waterPerLb: number;
}

/**
 * The per-category penalty model, keyed by food category.
 *
 * Values are the ones the food-waste logging uses (web
 * `src/lib/foodlytics/types.ts`, `CATEGORY_METRIC_MAP`). If the two ever
 * disagree, the food-waste logging is wrong — this is the canonical form.
 */
export const FOOD_CATEGORY_PENALTY: Record<FoodCategory, CategoryPenalty> = {
  produce: { label: "Produce (Fruits & Veggies)", co2PerLb: 1.4, waterPerLb: 35 },
  dairy: { label: "Dairy & Eggs", co2PerLb: 4.8, waterPerLb: 120 },
  meat_seafood: { label: "Meat & Seafood", co2PerLb: 12.5, waterPerLb: 600 },
  bakery: { label: "Bakery & Bread", co2PerLb: 1.8, waterPerLb: 80 },
  dry_pantry: { label: "Dry Goods & Pantry", co2PerLb: 1.2, waterPerLb: 45 },
  meals: { label: "Prepared Meals", co2PerLb: 3.2, waterPerLb: 150 },
  other: { label: "Other", co2PerLb: 2.0, waterPerLb: 90 },
};

/** A single household waste log entry, in the shape the footprint computes from. */
export interface FootprintLogEntry {
  /** Category as stored (free text); unrecognised or null falls back to "other". */
  category: string | null;
  /** Weight in lbs. */
  weightLbs: number;
  /** Paid cost in USD; not used by the footprint but kept for parity with the log. */
  costUsd?: number | null;
  /** Discard date, ISO yyyy-mm-dd. */
  discardDate: string;
}

export interface ComputedLogEntry {
  category: FoodCategory;
  label: string;
  weightLbs: number;
  costUsd: number | null;
  discardDate: string;
  co2Lbs: number;
  waterGal: number;
}

export interface CategoryBreakdown {
  category: FoodCategory;
  label: string;
  entryCount: number;
  weightLbs: number;
  co2Lbs: number;
  waterGal: number;
}

export interface DailyBreakdown {
  date: string;
  entryCount: number;
  weightLbs: number;
  co2Lbs: number;
  waterGal: number;
}

export interface FootprintTotals {
  entryCount: number;
  weightLbs: number;
  costUsd: number;
  co2Lbs: number;
  waterGal: number;
}

export interface HouseholdFootprint {
  totals: FootprintTotals;
  byCategory: CategoryBreakdown[];
  /** One row per distinct discard date, ascending — the real-time series. */
  daily: DailyBreakdown[];
}

function isFoodCategory(value: string | null | undefined): value is FoodCategory {
  return value != null && Object.prototype.hasOwnProperty.call(FOOD_CATEGORY_PENALTY, value);
}

/** Resolve a stored category to the canonical penalty model. Unknown → "other". */
export function resolveCategory(category: string | null | undefined): FoodCategory {
  return isFoodCategory(category) ? category : "other";
}

/**
 * Compute one entry's footprint penalty, rounding exactly as the food-waste
 * logging does: CO2 to one decimal in lbs, water to whole gallons.
 */
export function computeEntryPenalty(
  category: string | null | undefined,
  weightLbs: number,
  costUsd?: number | null,
  discardDate?: string,
): ComputedLogEntry {
  const resolved = resolveCategory(category);
  const penalty = FOOD_CATEGORY_PENALTY[resolved];
  const weight = Number.isFinite(weightLbs) && weightLbs > 0 ? weightLbs : 0;
  return {
    category: resolved,
    label: penalty.label,
    weightLbs: weight,
    costUsd: Number.isFinite(costUsd) ? Number(costUsd) : null,
    discardDate: discardDate ?? "",
    co2Lbs: Number((weight * penalty.co2PerLb).toFixed(1)),
    waterGal: Math.round(weight * penalty.waterPerLb),
  };
}

/**
 * Compute the household footprint from a list of waste log entries.
 *
 * Sums the per-entry rounded penalties (the same values the dashboard shows),
 * so the totals agree with the entries — not with a raw re-computation that
 * would drift from the food-waste logging model by rounding.
 */
export function computeHouseholdFootprint(entries: FootprintLogEntry[]): HouseholdFootprint {
  const computed = entries.map((entry) =>
    computeEntryPenalty(entry.category, entry.weightLbs, entry.costUsd ?? null, entry.discardDate)
  );

  const totals: FootprintTotals = {
    entryCount: computed.length,
    weightLbs: 0,
    costUsd: 0,
    co2Lbs: 0,
    waterGal: 0,
  };

  const byCategory = new Map<FoodCategory, CategoryBreakdown>();
  const byDate = new Map<string, DailyBreakdown>();

  for (const entry of computed) {
    totals.weightLbs += entry.weightLbs;
    totals.co2Lbs += entry.co2Lbs;
    totals.waterGal += entry.waterGal;
    if (entry.costUsd != null) totals.costUsd += entry.costUsd;

    const cat = byCategory.get(entry.category) ?? {
      category: entry.category,
      label: entry.label,
      entryCount: 0,
      weightLbs: 0,
      co2Lbs: 0,
      waterGal: 0,
    };
    cat.entryCount += 1;
    cat.weightLbs += entry.weightLbs;
    cat.co2Lbs += entry.co2Lbs;
    cat.waterGal += entry.waterGal;
    byCategory.set(entry.category, cat);

    const date = entry.discardDate || "unknown";
    const day = byDate.get(date) ?? {
      date,
      entryCount: 0,
      weightLbs: 0,
      co2Lbs: 0,
      waterGal: 0,
    };
    day.entryCount += 1;
    day.weightLbs += entry.weightLbs;
    day.co2Lbs += entry.co2Lbs;
    day.waterGal += entry.waterGal;
    byDate.set(date, day);
  }

  return {
    totals: {
      ...totals,
      weightLbs: Number(totals.weightLbs.toFixed(2)),
      costUsd: Number(totals.costUsd.toFixed(2)),
      co2Lbs: Number(totals.co2Lbs.toFixed(1)),
    },
    byCategory: [...byCategory.values()].sort((a, b) => b.co2Lbs - a.co2Lbs).map((c) => ({
      ...c,
      weightLbs: Number(c.weightLbs.toFixed(2)),
      co2Lbs: Number(c.co2Lbs.toFixed(1)),
    })),
    daily: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map((d) => ({
      ...d,
      weightLbs: Number(d.weightLbs.toFixed(2)),
      co2Lbs: Number(d.co2Lbs.toFixed(1)),
    })),
  };
}
