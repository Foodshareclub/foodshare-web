import { describe, expect, test } from "bun:test";
import {
  computeModerationSla,
  MODERATION_SLA_DEFAULT_THRESHOLD_HOURS,
  MODERATION_SLA_THRESHOLDS_HOURS,
  percentileCont,
  roundTo1,
  slaThresholdHours,
  type SlaOpenRow,
  type SlaResolvedRow,
} from "@/lib/data/reports";

const NOW = Date.parse("2026-12-19T12:00:00Z");
const HOUR_MS = 3_600_000;

function iso(hoursAgo: number): string {
  return new Date(NOW - hoursAgo * HOUR_MS).toISOString();
}

describe("slaThresholdHours (decision D1, provisional)", () => {
  test("safety_concern carries the 24h budget", () => {
    expect(slaThresholdHours("safety_concern")).toBe(24);
    expect(MODERATION_SLA_THRESHOLDS_HOURS.safety_concern).toBe(24);
  });

  test("every other reason carries the 72h default", () => {
    for (const reason of ["spam", "inappropriate", "misleading", "expired", "wrong_location", "duplicate", "other"]) {
      expect(slaThresholdHours(reason)).toBe(MODERATION_SLA_DEFAULT_THRESHOLD_HOURS);
      expect(MODERATION_SLA_DEFAULT_THRESHOLD_HOURS).toBe(72);
    }
  });
});

describe("percentileCont (Postgres percentile_cont semantics)", () => {
  test("empty input is null", () => {
    expect(percentileCont([], 0.5)).toBeNull();
  });

  test("single value is the value", () => {
    expect(percentileCont([42], 0.5)).toBe(42);
    expect(percentileCont([42], 0.95)).toBe(42);
  });

  test("interpolates linearly like percentile_cont", () => {
    const vals = [1, 2, 3, 4];
    expect(percentileCont(vals, 0.5)).toBeCloseTo(2.5, 10);
    // idx = 0.95 * 3 = 2.85 -> 3 + 0.85 * (4 - 3)
    expect(percentileCont(vals, 0.95)).toBeCloseTo(3.85, 10);
    // idx = 0.5 * 3 = 1.5 -> exact midpoint already covered; 0.0 -> first
    expect(percentileCont(vals, 0)).toBe(1);
  });
});

describe("roundTo1 (numeric(10,1) cast semantics)", () => {
  test("rounds half away from zero", () => {
    expect(roundTo1(2.25)).toBe(2.3);
    expect(roundTo1(2.24)).toBe(2.2);
    expect(roundTo1(-2.25)).toBe(-2.3);
    expect(roundTo1(24.05)).toBe(24.1);
  });
});

describe("computeModerationSla", () => {
  test("empty inputs yield nulls, not zeros-as-values", () => {
    const out = computeModerationSla([], [], NOW);
    expect(out.openCount).toBe(0);
    expect(out.oldestOpenHours).toBeNull();
    expect(out.liveBreaches).toEqual([]);
    expect(out.resolved30d).toBe(0);
    expect(out.tfrP50Hours).toBeNull();
    expect(out.tfrP95Hours).toBeNull();
    expect(out.breachRatePct).toBeNull();
    expect(out.byReason).toEqual([]);
  });

  test("breach is strict: exactly at budget does not breach", () => {
    const open: SlaOpenRow[] = [
      { id: "a", post_id: 1, reason: "safety_concern", created_at: iso(24) },
      { id: "b", post_id: 2, reason: "spam", created_at: iso(72) },
      { id: "c", post_id: 3, reason: "safety_concern", created_at: iso(24.1) },
      { id: "d", post_id: 4, reason: "spam", created_at: iso(72.1) },
    ];
    const out = computeModerationSla(open, [], NOW);
    expect(out.openCount).toBe(4);
    expect(out.liveBreaches.map((b) => b.id)).toEqual(["d", "c"]);
    expect(out.oldestOpenHours).toBeCloseTo(72.1, 6);
  });

  test("breach list orders by elapsed DESC", () => {
    const open: SlaOpenRow[] = [
      { id: "young", post_id: 10, reason: "spam", created_at: iso(73) },
      { id: "older", post_id: 11, reason: "spam", created_at: iso(100) },
      { id: "oldest", post_id: 12, reason: "safety_concern", created_at: iso(30) },
    ];
    const out = computeModerationSla(open, [], NOW);
    expect(out.liveBreaches.map((b) => b.id)).toEqual(["older", "young", "oldest"]);
  });

  test("resolved window reproduces §3.4 query 2 arithmetic", () => {
    // tfr hours: 10, 20, 30, 100
    const resolved: SlaResolvedRow[] = [
      { id: "r1", reason: "spam", created_at: iso(20), resolved_at: iso(10) },
      { id: "r2", reason: "spam", created_at: iso(40), resolved_at: iso(20) },
      { id: "r3", reason: "safety_concern", created_at: iso(60), resolved_at: iso(30) },
      { id: "r4", reason: "spam", created_at: iso(110), resolved_at: iso(10) },
    ];
    const out = computeModerationSla([], resolved, NOW);
    expect(out.resolved30d).toBe(4);
    // sorted [10,20,30,100]: p50 = 25, p95 = 30 + 0.85*70 = 89.5
    expect(out.tfrP50Hours).toBeCloseTo(25, 6);
    expect(out.tfrP95Hours).toBeCloseTo(89.5, 6);
    // historical breaches: 30 > 24 (safety_concern), 100 > 72 (spam)
    expect(out.historicalBreaches).toBe(2);
    expect(out.breachRatePct).toBeCloseTo(50, 6);
    // per-reason decomposition sums to widget 3
    const spam = out.byReason.find((r) => r.reason === "spam");
    const safety = out.byReason.find((r) => r.reason === "safety_concern");
    expect(spam).toEqual({ reason: "spam", count: 3, breaches: 1 });
    expect(safety).toEqual({ reason: "safety_concern", count: 1, breaches: 1 });
    expect(out.byReason.reduce((sum, r) => sum + r.count, 0)).toBe(out.resolved30d);
    expect(out.byReason.reduce((sum, r) => sum + r.breaches, 0)).toBe(out.historicalBreaches);
  });

  test("breach rows carry only id, post_id, reason, elapsed — no reporter fields", () => {
    const open: SlaOpenRow[] = [{ id: "x", post_id: 99, reason: "spam", created_at: iso(80) }];
    const out = computeModerationSla(open, [], NOW);
    const breach = out.liveBreaches[0]!;
    expect(Object.keys(breach).sort()).toEqual(["created_at", "elapsed_hours", "id", "post_id", "reason"]);
  });
});
