import { describe, expect, it } from "bun:test";
import {
  ageInWeeks,
  DEFAULT_LIQUIDITY_LIMIT,
  cohortState,
  filterRows,
  formatHours,
  formatPercent,
  isEstimateOnly,
  latestGeneratedAt,
  METRIC_DEFINITIONS,
  mondayOf,
  parseLiquidityRows,
  rateDisplay,
  rowsForAxis,
  timeToClaimDisplay,
  type LiquidityRow,
} from "../marketplace-liquidity";

// Documented spot week (definition doc Rev 2): listing 2023-02-20, 23/1 @
// 0.043478, median 4,555.8 h. Seconds: 4555.8 * 3600 = 16,400,880.
const SPOT_WEEK: LiquidityRow = {
  cohort_week: "2023-02-20",
  axis: "listing",
  denom: 23,
  numer: 1,
  rate: 0.043478,
  median_to_claim_sec: 16400880,
  p90_to_claim_sec: 50270760,
  generated_at: "2026-12-29T05:30:00Z",
};

const REF = new Date("2026-12-31T12:00:00Z"); // Monday 2026-12-28

describe("labels match the definition doc", () => {
  it("uses the four doc labels on the right axes", () => {
    expect(METRIC_DEFINITIONS["claim-rate"].label).toBe("Claim rate");
    expect(METRIC_DEFINITIONS["claim-rate"].axis).toBe("listing");
    expect(METRIC_DEFINITIONS["time-to-claim"].label).toBe("Time-to-claim");
    expect(METRIC_DEFINITIONS["time-to-claim"].axis).toBe("listing");
    expect(METRIC_DEFINITIONS["donor-retention"].label).toBe("Donor retention");
    expect(METRIC_DEFINITIONS["donor-retention"].axis).toBe("donor");
    expect(METRIC_DEFINITIONS["repeat-rate"].label).toBe("Repeat rate");
    expect(METRIC_DEFINITIONS["repeat-rate"].axis).toBe("claimer");
    for (const def of Object.values(METRIC_DEFINITIONS)) {
      expect(def.numerator.length).toBeGreaterThan(0);
      expect(def.denominator.length).toBeGreaterThan(0);
      expect(def.exclusions.length).toBeGreaterThan(0);
    }
  });
});

describe("parseLiquidityRows", () => {
  it("parses RPC JSON without changing values", () => {
    const parsed = parseLiquidityRows([SPOT_WEEK]);
    expect(parsed).toEqual([SPOT_WEEK]);
  });

  it("returns [] for non-arrays and drops malformed rows instead of zero-filling", () => {
    expect(parseLiquidityRows(null)).toEqual([]);
    expect(parseLiquidityRows({})).toEqual([]);
    expect(parseLiquidityRows([{ cohort_week: "2026-01-05", axis: "bogus", denom: 1 }])).toEqual([]);
    expect(parseLiquidityRows([null, "x", SPOT_WEEK])).toEqual([SPOT_WEEK]);
  });

  it("preserves NULLs as missing, not 0", () => {
    const [row] = parseLiquidityRows([{ ...SPOT_WEEK, numer: null, rate: null, median_to_claim_sec: null }]);
    expect(row.numer).toBeNull();
    expect(row.rate).toBeNull();
    expect(row.median_to_claim_sec).toBeNull();
  });
});

describe("rowsForAxis / formatting", () => {
  it("sorts oldest cohort first", () => {
    const rows = [SPOT_WEEK, { ...SPOT_WEEK, cohort_week: "2023-01-23" }];
    expect(rowsForAxis(rows, "listing").map((r) => r.cohort_week)).toEqual(["2023-01-23", "2023-02-20"]);
    expect(rowsForAxis(rows, "donor")).toEqual([]);
  });

  it("formats the spot week exactly: 4.35% and 4,555.8 h", () => {
    expect(formatPercent(0.043478 * 100)).toBe("4.35%");
    expect(formatHours(16400880 / 3600)).toBe("4,555.8 h");
  });
});

describe("Rev 3 suppression rules", () => {
  it("claim rate: denom 0 is no-data, denom < 20 suppressed, denom 20 shows", () => {
    expect(rateDisplay("claim-rate", { ...SPOT_WEEK, denom: 0, numer: 0, rate: 0 })).toEqual({ kind: "no-data" });
    expect(
      rateDisplay("claim-rate", {
        ...SPOT_WEEK,
        denom: 19,
        numer: 1,
        rate: 0.052632,
      }).kind,
    ).toBe("suppressed");
    expect(
      rateDisplay("claim-rate", {
        ...SPOT_WEEK,
        denom: 20,
        numer: 1,
        rate: 0.05,
      }),
    ).toEqual({
      kind: "value",
      percent: 5,
    });
  });

  it("donor and repeat rates share the denom < 20 floor", () => {
    const small = {
      ...SPOT_WEEK,
      axis: "donor" as const,
      denom: 8,
      numer: 1,
      rate: 0.125,
    };
    expect(rateDisplay("donor-retention", small).kind).toBe("suppressed");
    expect(rateDisplay("repeat-rate", small).kind).toBe("suppressed");
  });

  it("null rate is missing, never 0", () => {
    expect(rateDisplay("claim-rate", { ...SPOT_WEEK, rate: null })).toEqual({
      kind: "missing",
    });
  });

  it("time-to-claim: numer < 10 suppressed, NULL median missing, numer 10 shows hours", () => {
    expect(timeToClaimDisplay(SPOT_WEEK).kind).toBe("suppressed"); // numer 1
    expect(
      timeToClaimDisplay({
        ...SPOT_WEEK,
        median_to_claim_sec: null,
        p90_to_claim_sec: null,
      }),
    ).toEqual({
      kind: "missing",
    });
    expect(timeToClaimDisplay({ ...SPOT_WEEK, numer: 10 })).toEqual({
      kind: "value",
      medianHours: 4555.8,
      p90Hours: 13964.1,
    });
  });
});

describe("maturity", () => {
  it("computes age from Monday buckets", () => {
    expect(mondayOf(new Date("2026-12-31T12:00:00Z"))).toBe("2026-12-28");
    expect(ageInWeeks("2026-12-28", REF)).toBe(0);
    expect(ageInWeeks("2026-12-07", REF)).toBe(3);
  });

  it("claim matures at age >= 4; donor at age > 4; repeat at age >= 12", () => {
    expect(cohortState("claim-rate", "2026-12-07", REF)).toBe("open"); // age 3
    expect(cohortState("claim-rate", "2026-11-30", REF)).toBe("mature"); // age 4
    expect(cohortState("donor-retention", "2026-11-30", REF)).toBe("open"); // age 4, not > 4
    expect(cohortState("donor-retention", "2026-11-23", REF)).toBe("mature"); // age 5
    expect(cohortState("repeat-rate", "2026-10-12", REF)).toBe("open"); // age 11
    expect(cohortState("repeat-rate", "2026-10-05", REF)).toBe("mature"); // age 12
  });

  it("flags pre-2026-12-17 cohorts as estimate-only", () => {
    expect(isEstimateOnly("2026-12-14")).toBe(true);
    expect(isEstimateOnly("2026-12-21")).toBe(false);
  });
});

describe("filterRows", () => {
  const rows: LiquidityRow[] = [
    { ...SPOT_WEEK, cohort_week: "2026-11-30" },
    { ...SPOT_WEEK, cohort_week: "2026-12-28" },
    { ...SPOT_WEEK, cohort_week: "2026-12-07" },
  ];

  it("window keeps the most recent N cohorts", () => {
    const kept = filterRows(rows, { windowWeeks: 1, matureOnly: false, metric: "all" }, REF);
    expect(kept.map((r) => r.cohort_week)).toEqual(["2026-12-28"]);
  });

  it("matureOnly drops open cohorts", () => {
    const kept = filterRows(rows, { windowWeeks: null, matureOnly: true, metric: "all" }, REF);
    expect(kept.map((r) => r.cohort_week)).toEqual(["2026-11-30"]);
  });
});

describe("default fetch limit", () => {
  it("covers every recorded row (942 at review) instead of the old 260-row truncation", () => {
    expect(DEFAULT_LIQUIDITY_LIMIT).toBeGreaterThanOrEqual(1000);
    expect(DEFAULT_LIQUIDITY_LIMIT).toBeGreaterThan(942);
  });

  it('"all" (windowWeeks: null) keeps a >260-row fixture whole', () => {
    const axes = ["listing", "donor", "claimer"] as const;
    const big: LiquidityRow[] = [];
    for (let w = 0; w < 90; w++) {
      const week = new Date(Date.UTC(2026, 11, 28) - w * 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
      for (const axis of axes) big.push({ ...SPOT_WEEK, cohort_week: week, axis });
    }
    expect(big.length).toBe(270);
    expect(filterRows(big, { windowWeeks: null, matureOnly: false, metric: "all" }, REF)).toHaveLength(270);
  });
});

describe("latestGeneratedAt", () => {
  it("returns the newest stamp or null", () => {
    expect(latestGeneratedAt([])).toBeNull();
    expect(
      latestGeneratedAt([
        { ...SPOT_WEEK, generated_at: "2026-12-29T05:30:00Z" },
        { ...SPOT_WEEK, generated_at: "2026-12-30T05:30:00Z" },
      ]),
    ).toBe("2026-12-30T05:30:00Z");
  });
});
