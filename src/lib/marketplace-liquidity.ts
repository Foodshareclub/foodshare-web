/**
 * Marketplace liquidity dashboard — display layer (pure, no I/O).
 *
 * Consumes the weekly cohort output of migration
 * `20270115000000_marketplace_liquidity_weekly.sql` via
 * `public.get_marketplace_liquidity_weekly`. This module never computes a
 * metric: it only parses, pivots, filters, and formats rows exactly as the
 * query returned them, and applies the Rev 3 display rules from
 * `docs/MARKETPLACE_LIQUIDITY_METRICS_2026-12-19.md`:
 *
 * - Always show `numer` and `denom` beside any rate.
 * - Suppress a rate (render "—", never 0) below sample-size floors:
 *   claim rate denom < 20; time-to-claim numer (claims) < 10;
 *   donor retention / repeat rate denom < 20. `denom = 0` renders "no data".
 * - Show `generated_at` and cohort state (open / mature) on every panel.
 * - Time-to-claim is NULL (never 0) for unclaimed cohorts.
 */

export const LIQUIDITY_AXES = ["listing", "donor", "claimer"] as const;
export type LiquidityAxis = (typeof LIQUIDITY_AXES)[number];

export type MetricId = "claim-rate" | "time-to-claim" | "donor-retention" | "repeat-rate";

export const METRIC_IDS: readonly MetricId[] = ["claim-rate", "time-to-claim", "donor-retention", "repeat-rate"];

/** One row of `metrics.marketplace_liquidity_weekly`, as returned by the RPC. */
export interface LiquidityRow {
  cohort_week: string; // ISO Monday date, e.g. "2023-02-20"
  axis: LiquidityAxis;
  denom: number | null;
  numer: number | null;
  rate: number | null; // fraction 0–1, rounded to 6dp by the migration
  median_to_claim_sec: number | null;
  p90_to_claim_sec: number | null;
  generated_at: string | null;
}

export interface MetricDefinition {
  id: MetricId;
  /** Label verbatim from the definition doc. */
  label: string;
  axis: LiquidityAxis;
  unit: string;
  numerator: string;
  denominator: string;
  window: string;
  exclusions: string;
  maturity: string;
  /** Source columns the displayed values are formatted from, for traceability. */
  sourceFields: string;
  suppression: string;
}

export const METRIC_DEFINITIONS: Record<MetricId, MetricDefinition> = {
  "claim-rate": {
    id: "claim-rate",
    label: "Claim rate",
    axis: "listing",
    unit: "Listing",
    numerator:
      "Listings posted in week W with ≥1 non-deleted `rooms` row (a claim is a rooms row; multiple rooms count once).",
    denominator: "Live, non-SMOKE listings posted in week W.",
    window:
      "Ever-claimed as of `generated_at` (unbounded; a claim 582 days later counts). Cohort: listing `created_at` week.",
    exclusions:
      "Soft-deleted (taken-down) listings, SMOKE test listings, soft-deleted/orphan rooms. Probe-user exclusion does not apply to the listing axis (known asymmetry, Rev 3).",
    maturity: "Open until the cohort is ≥4 weeks old; comparisons only on cohorts ≥4 weeks old.",
    sourceFields: "rate, numer, denom (axis = listing)",
    suppression: "Rate suppressed (—) when denom < 20. denom = 0 renders “no data”.",
  },
  "time-to-claim": {
    id: "time-to-claim",
    label: "Time-to-claim",
    axis: "listing",
    unit: "Claimed listing",
    numerator: "First `rooms.created_at` − `posts.created_at` per claimed listing (first room only).",
    denominator: "Claimed listings in the cohort (numer). Unclaimed listings have no value — NULL, never 0.",
    window:
      "Per posting-week cohort. Report median + p90. Rooms created before 2026-12-17 carry `last_message_time` as `created_at` (upper bound) — pre-2026-12-17 cohorts are estimate-only.",
    exclusions: "Unclaimed listings (no time-to-claim exists); taken-down listings; soft-deleted rooms.",
    maturity: "Same listing-cohort rule as claim rate: open until ≥4 weeks old.",
    sourceFields: "median_to_claim_sec, p90_to_claim_sec, numer (axis = listing)",
    suppression: "Median/p90 suppressed (—) when fewer than 10 claims (numer < 10) or the value is NULL.",
  },
  "donor-retention": {
    id: "donor-retention",
    label: "Donor retention",
    axis: "donor",
    unit: "Donor (`posts.profile_id`)",
    numerator: "Donors whose first listing was in week W and who posted another listing in W+1 … W+N (N = 4).",
    denominator: "Distinct donors whose first listing was in week W.",
    window:
      "N = 4 weeks (`metrics.marketplace_liquidity_donor_window()`). Cohort: donor first-post week. Immature weeks (W+4 ≥ current week) read low by construction.",
    exclusions: "Soft-deleted profiles; probe/test users (cleanup_probe_registrations email pattern).",
    maturity: "Mature iff the current ISO week > W+4 (window W+1..W+4 fully elapsed).",
    sourceFields: "rate, numer, denom (axis = donor)",
    suppression: "Rate suppressed (—) when denom < 20. denom = 0 renders “no data”.",
  },
  "repeat-rate": {
    id: "repeat-rate",
    label: "Repeat rate",
    axis: "claimer",
    unit: "Claimer (`rooms.requester`)",
    numerator: "Claimers whose first claim was in week W and who claimed again in a strictly later week.",
    denominator: "Distinct claimers whose first claim was in week W.",
    window: "Unbounded-ever as of `generated_at`. Cohort: claimer first-claim week.",
    exclusions: "Probe users, soft-deleted profiles, soft-deleted listings/rooms, SMOKE listings.",
    maturity: "Decision-grade only at cohort age ≥12 weeks; younger cohorts are open.",
    sourceFields: "rate, numer, denom (axis = claimer)",
    suppression: "Rate suppressed (—) when denom < 20. denom = 0 renders “no data”.",
  },
};

export const MIN_DENOM_FOR_RATE = 20;
export const MIN_CLAIMS_FOR_TIME_TO_CLAIM = 10;
/**
 * Default `p_limit` for `getMarketplaceLiquidityWeekly`. The RPC applies
 * `LIMIT p_limit` with no server-side cap, so this is the only bound on
 * "All cohorts". At review, 942 rows were recorded (314 weeks × 3 axes);
 * 2000 covers every recorded row plus ~666 weeks of headroom, so the
 * default fetch returns the full recorded history instead of truncating
 * at the old 260-row default (~86 weeks).
 */
export const DEFAULT_LIQUIDITY_LIMIT = 2000;
/** Cohorts at or before this Monday use the pre-20261217010000 room timestamp (upper bound). */
export const ESTIMATE_ONLY_BEFORE = "2026-12-17";

/** Parse unknown RPC JSON into well-formed rows; malformed rows are dropped, never coerced to 0. */
export function parseLiquidityRows(data: unknown): LiquidityRow[] {
  if (!Array.isArray(data)) return [];
  const rows: LiquidityRow[] = [];
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    if (typeof r.cohort_week !== "string" || !LIQUIDITY_AXES.includes(r.axis as LiquidityAxis)) continue;
    rows.push({
      cohort_week: r.cohort_week,
      axis: r.axis as LiquidityAxis,
      denom: toNumberOrNull(r.denom),
      numer: toNumberOrNull(r.numer),
      rate: toNumberOrNull(r.rate),
      median_to_claim_sec: toNumberOrNull(r.median_to_claim_sec),
      p90_to_claim_sec: toNumberOrNull(r.p90_to_claim_sec),
      generated_at: typeof r.generated_at === "string" ? r.generated_at : null,
    });
  }
  return rows;
}

function toNumberOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

/** Rows for one axis, oldest cohort first — the order tables and charts render in. */
export function rowsForAxis(rows: readonly LiquidityRow[], axis: LiquidityAxis): LiquidityRow[] {
  return rows.filter((row) => row.axis === axis).sort((a, b) => a.cohort_week.localeCompare(b.cohort_week));
}

/** Monday (UTC) of the week containing `date`, as an ISO date string. */
export function mondayOf(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

export function ageInWeeks(cohortWeek: string, referenceDate: Date): number {
  const cohortMs = Date.parse(`${cohortWeek}T00:00:00Z`);
  const refMs = Date.parse(`${mondayOf(referenceDate)}T00:00:00Z`);
  if (!Number.isFinite(cohortMs) || !Number.isFinite(refMs)) return 0;
  return Math.max(0, Math.round((refMs - cohortMs) / (7 * 24 * 60 * 60 * 1000)));
}

export type CohortState = "mature" | "open";

export function cohortState(metric: MetricId, cohortWeek: string, referenceDate: Date): CohortState {
  const age = ageInWeeks(cohortWeek, referenceDate);
  switch (metric) {
    case "claim-rate":
    case "time-to-claim":
      return age >= 4 ? "mature" : "open";
    case "donor-retention":
      return age > 4 ? "mature" : "open";
    case "repeat-rate":
      return age >= 12 ? "mature" : "open";
  }
}

export function isEstimateOnly(cohortWeek: string): boolean {
  return cohortWeek < ESTIMATE_ONLY_BEFORE;
}

export type RateDisplay =
  | { kind: "value"; percent: number }
  | { kind: "suppressed"; reason: string }
  | { kind: "no-data" }
  | { kind: "missing" };

/** Rate display for claim-rate / donor-retention / repeat-rate, per Rev 3 floors. */
export function rateDisplay(metric: Exclude<MetricId, "time-to-claim">, row: LiquidityRow): RateDisplay {
  if (row.denom === null) return { kind: "missing" };
  if (row.denom === 0) return { kind: "no-data" };
  if (row.numer === null || row.rate === null) return { kind: "missing" };
  if (row.denom < MIN_DENOM_FOR_RATE) {
    return {
      kind: "suppressed",
      reason: `denom ${row.denom} < ${MIN_DENOM_FOR_RATE}`,
    };
  }
  return { kind: "value", percent: row.rate * 100 };
}

export type TimeToClaimDisplay =
  | { kind: "value"; medianHours: number; p90Hours: number }
  | { kind: "suppressed"; reason: string }
  | { kind: "missing" };

export function timeToClaimDisplay(row: LiquidityRow): TimeToClaimDisplay {
  if (row.median_to_claim_sec === null || row.p90_to_claim_sec === null) return { kind: "missing" };
  if (row.numer === null || row.numer < MIN_CLAIMS_FOR_TIME_TO_CLAIM) {
    return {
      kind: "suppressed",
      reason: `numer ${row.numer ?? "unknown"} < ${MIN_CLAIMS_FOR_TIME_TO_CLAIM} claims`,
    };
  }
  return {
    kind: "value",
    medianHours: row.median_to_claim_sec / 3600,
    p90Hours: row.p90_to_claim_sec / 3600,
  };
}

export function formatPercent(percent: number): string {
  return `${percent.toFixed(2)}%`;
}

export function formatHours(hours: number): string {
  return `${hours.toLocaleString("en-US", { maximumFractionDigits: 1 })} h`;
}

export function formatCount(value: number | null): string {
  return value === null ? "—" : value.toLocaleString("en-US");
}

export interface LiquidityFilters {
  /** Keep only the most recent N cohorts; null = all. */
  windowWeeks: number | null;
  matureOnly: boolean;
  metric: MetricId | "all";
}

export function filterRows(
  rows: readonly LiquidityRow[],
  filters: LiquidityFilters,
  referenceDate: Date,
): LiquidityRow[] {
  let result = [...rows];
  if (filters.windowWeeks !== null) {
    const cutoff = Date.parse(`${mondayOf(referenceDate)}T00:00:00Z`) - filters.windowWeeks * 7 * 24 * 60 * 60 * 1000;
    const cutoffIso = new Date(cutoff).toISOString().slice(0, 10);
    result = result.filter((row) => row.cohort_week >= cutoffIso);
  }
  if (filters.matureOnly) {
    result = result.filter((row) => {
      const metric = METRIC_IDS.find((id) => METRIC_DEFINITIONS[id].axis === row.axis);
      return metric ? cohortState(metric, row.cohort_week, referenceDate) === "mature" : false;
    });
  }
  return result;
}

export function latestGeneratedAt(rows: readonly LiquidityRow[]): string | null {
  const stamps = rows
    .map((row) => row.generated_at)
    .filter((v): v is string => Boolean(v))
    .sort();
  return stamps.length > 0 ? stamps[stamps.length - 1] : null;
}
