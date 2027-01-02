import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { LiquidityDashboard } from "@/app/admin/liquidity/LiquidityDashboard";
import type { LiquidityRow } from "@/lib/marketplace-liquidity";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, screen } from "@testing-library/react";

beforeAll(() => {
  if (typeof window === "undefined") {
    GlobalRegistrator.register();
  }
});

afterEach(() => {
  cleanup();
});

// Fixture mirrors documented query output (definition doc Rev 2 spot week
// 2023-02-20: 23/1 @ 0.043478, median 4,555.8 h) plus one empty, one
// suppressed, and one mature donor cohort.
const FIXTURE: LiquidityRow[] = [
  {
    cohort_week: "2023-02-20",
    axis: "listing",
    denom: 23,
    numer: 1,
    rate: 0.043478,
    median_to_claim_sec: 16400880,
    p90_to_claim_sec: 50270760,
    generated_at: "2026-12-29T05:30:00Z",
  },
  {
    cohort_week: "2026-12-21",
    axis: "listing",
    denom: 0,
    numer: 0,
    rate: null,
    median_to_claim_sec: null,
    p90_to_claim_sec: null,
    generated_at: "2026-12-29T05:30:00Z",
  },
  {
    cohort_week: "2026-11-30",
    axis: "donor",
    denom: 53,
    numer: 4,
    rate: 0.075472,
    median_to_claim_sec: null,
    p90_to_claim_sec: null,
    generated_at: "2026-12-29T05:30:00Z",
  },
  {
    cohort_week: "2026-11-30",
    axis: "claimer",
    denom: 8,
    numer: 1,
    rate: 0.125,
    median_to_claim_sec: null,
    p90_to_claim_sec: null,
    generated_at: "2026-12-29T05:30:00Z",
  },
];

// 100 weeks × 3 axes = 300 rows (> the old 260-row fetch default).
const LARGE_FIXTURE: LiquidityRow[] = (() => {
  const axes = ["listing", "donor", "claimer"] as const;
  const rows: LiquidityRow[] = [];
  for (let w = 99; w >= 0; w--) {
    const week = new Date(Date.UTC(2026, 11, 28) - w * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    for (const axis of axes) {
      rows.push({
        cohort_week: week,
        axis,
        denom: 50,
        numer: 10,
        rate: 0.2,
        median_to_claim_sec: axis === "listing" ? 360000 : null,
        p90_to_claim_sec: axis === "listing" ? 720000 : null,
        generated_at: "2026-12-29T05:30:00Z",
      });
    }
  }
  return rows;
})();
const LARGE_OLDEST_WEEK = new Date(Date.UTC(2026, 11, 28) - 99 * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

describe("LiquidityDashboard with a >260-row fixture", () => {
  it('"All cohorts" renders the oldest week in every panel, not just the latest 260 rows', () => {
    expect(LARGE_FIXTURE.length).toBe(300);
    const { container } = render(<LiquidityDashboard rows={LARGE_FIXTURE} referenceDate="2026-12-31T12:00:00Z" />);
    // Oldest week: listing axis renders in claim-rate and time-to-claim, plus donor and claimer panels.
    expect(screen.getAllByText(LARGE_OLDEST_WEEK).length).toBe(4);
    expect(screen.getAllByText("2026-12-28").length).toBe(4);
    // 100 listing rows × 2 listing panels + 100 donor + 100 claimer.
    expect(container.querySelectorAll("tbody tr").length).toBe(400);
  });
});

describe("LiquidityDashboard", () => {
  it("renders all four metric panels with numer/denom traceable to the fixture", () => {
    render(<LiquidityDashboard rows={FIXTURE} referenceDate="2026-12-31T12:00:00Z" />);
    expect(screen.getByRole("heading", { name: "Claim rate" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Time-to-claim" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Donor retention" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Repeat rate" })).toBeTruthy();
    // Spot week: 1 / 23 -> 4.35%, shown beside numerator and denominator.
    expect(screen.getByText("4.35%")).toBeTruthy();
    // Same listing-axis cohort renders in both claim-rate and time-to-claim tables.
    expect(screen.getAllByText("2023-02-20").length).toBe(2);
    // Donor retention 4/53 -> 7.55%.
    expect(screen.getByText("7.55%")).toBeTruthy();
    // generated_at is visible.
    expect(screen.getByText(/Last recompute:/)).toBeTruthy();
  });

  it("shows definitions with numerator, denominator, and exclusions", () => {
    render(<LiquidityDashboard rows={FIXTURE} referenceDate="2026-12-31T12:00:00Z" />);
    expect(screen.getAllByText("Definition, numerator / denominator, exclusions").length).toBe(4);
    expect(screen.getAllByText(/Numerator:/).length).toBe(4);
    expect(screen.getAllByText(/Denominator:/).length).toBe(4);
    expect(screen.getAllByText(/Exclusions:/).length).toBe(4);
  });

  it("never implies zero: denom 0 is no data, small samples are suppressed", () => {
    render(<LiquidityDashboard rows={FIXTURE} referenceDate="2026-12-31T12:00:00Z" />);
    expect(screen.getByText("no data")).toBeTruthy();
    // Claimer denom 8 < 20 -> suppressed, not 12.50%.
    expect(screen.queryByText("12.50%")).toBeNull();
    expect(screen.getAllByText(/suppressed/).length).toBeGreaterThan(0);
    // Time-to-claim numer 1 < 10 -> no hours shown for the spot week.
    expect(screen.queryByText(/4,555\.8 h/)).toBeNull();
  });

  it("renders an empty state, not zeros, when there are no rows", () => {
    render(<LiquidityDashboard rows={[]} referenceDate="2026-12-31T12:00:00Z" />);
    expect(screen.getByText("No cohorts recorded yet")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Claim rate" })).toBeNull();
  });
});
