/**
 * t_d85fafea — community-health T&S dashboard slice tests.
 *
 * Covers the card's test contract: each metric's display formula in the
 * normal case AND the zero-denominator case (NULL → "—" — an empty
 * denominator is not zero), the mixed v1/v2 row rendering path (rows
 * recorded before the v2 T&S block carry v1 metrics — missing blocks render
 * "—" with the coverage note, never recomputed), the stale/empty rules, and
 * the service_role RPC fetcher contracts (non-admin never reaches the RPC;
 * wrapper errors surface as DATABASE_ERROR, never silent zeros).
 *
 * Transport mocked per the cohort-retention pattern: requireAdmin +
 * createAdminClient are mocked; the pure view-model builders are tested
 * directly against fixture rows shaped exactly like the landed migrations.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import type {
  CommunityHealthMetrics,
  CommunityHealthWeeklyRow,
  TransparencyMetrics,
  TransparencySnapshotRow,
} from "@/lib/data/trust-safety";

// ── mocked admin transport (house pattern: analytics-cohort-retention.test) ──

const rpcCalls: { name: string; args?: Record<string, unknown> }[] = [];
let rpcResponse: { data: unknown; error: { message: string } | null } = { data: null, error: null };

const rpcMock = mock((name: string, args?: Record<string, unknown>) => {
  rpcCalls.push({ name, args });
  return Promise.resolve(rpcResponse);
});

let isAdmin = true;

mock.module("@/lib/data/admin-check", () => ({
  requireAdmin: mock(() => (isAdmin ? Promise.resolve("admin-1") : Promise.reject(new Error("Admin access required")))),
  guardAdmin: mock(() => Promise.resolve({ userId: "admin-1", isAdmin: true })),
}));

mock.module("@/lib/supabase/admin", () => ({
  createAdminClient: mock(() => ({ rpc: rpcMock })),
}));

const {
  buildCommunityHealthViewModel,
  currentQuarterWindow,
  formatCount,
  formatHours,
  formatPer1k,
  formatPercent,
  formatPeriodLabel,
  formatUnrecorded,
  getCommunityHealthWeekly,
  getLatestTransparencySnapshot,
  getTransparencyReportCurrentQuarter,
  hasV2Blocks,
  isStaleWeek,
  STALE_AFTER_DAYS,
} = await import("@/lib/data/trust-safety");

// ── fixtures (field names mirror 20270108000000 + 20270109000000) ──

function makeMetrics(
  overrides: { v2?: boolean; ratesNull?: boolean; latencyNull?: boolean; reversalNull?: boolean } = {},
): CommunityHealthMetrics {
  const { v2 = true, ratesNull = false, latencyNull = false, reversalNull = false } = overrides;
  const base: CommunityHealthMetrics = {
    schema_version: v2 ? 2 : 1,
    volume: { posts_created: 1000, forum_posts_created: 200, listing_reports_received: 12, forum_reports_received: 5 },
    rates_per_1k_posts: {
      listing_reports_per_1k_posts: ratesNull ? null : 12,
      forum_reports_per_1k_forum_posts: ratesNull ? null : 25,
      note: "Rates use each surface's own denominator (Simpson rule).",
    },
    moderation_latency_hours: {
      listing_notice_median_hours: latencyNull ? null : 8.5,
      listing_notice_p90_hours: latencyNull ? null : 24,
      listing_notices_resolved: 10,
      listing_notices_unresolved: 2,
      forum_notice_median_hours: latencyNull ? null : 4,
      forum_notice_p90_hours: latencyNull ? null : 12,
      forum_notices_resolved: 4,
      forum_notices_unresolved: 1,
      appeal_decision_median_hours: latencyNull ? null : 120,
      appeal_decision_p90_hours: latencyNull ? null : 300,
      appeals_decided: 8,
      note: "Latency percentiles over resolved notices; NULL when no resolutions.",
    },
    appeals: {
      received: 10,
      upheld: 2,
      rejected: 6,
      closed: 2,
      pending_now: 3,
      reversal_rate: reversalNull ? null : 0.25,
      note: "Reversal rate = upheld / decided; NULL when nothing decided.",
    },
    coverage: {
      posts_first_record: "2026-01-01T00:00:00Z",
      forum_first_record: "2026-02-01T00:00:00Z",
      post_reports_first_record: "2026-01-15T00:00:00Z",
      forum_reports_first_record: "2026-02-15T00:00:00Z",
      moderation_actions_first_record: "2026-01-10T00:00:00Z",
      appeals_first_record: "2026-03-01T00:00:00Z",
      note: "First-record stamps bound every window; earlier weeks are coverage gaps.",
    },
  };
  if (!v2) return base;
  return {
    ...base,
    enforcement: {
      listing_enforcement_rate: 0.4,
      forum_enforcement_rate: 0.5,
      listing_enforced: 4,
      listing_notices: 10,
      forum_enforced: 2,
      forum_notices: 4,
      note: "Enforcement action rate = enforced / notices; NULL when no notices.",
    },
    first_response: {
      listing_first_action_median_hours: 2,
      listing_first_action_p90_hours: 6,
      listing_first_action_count: 9,
      // forum side NULL-by-design: no production writer for forum_moderator_logs.
      forum_first_response_median_hours: null,
      forum_first_response_p90_hours: null,
      forum_first_response_count: 0,
      note: "Listing first-response is a lower bound (dismissals record no action); forum NULL until a writer lands.",
    },
    repeat_offenders: {
      forum_repeat_offender_rate: 0.1,
      forum_offenders_total: 10,
      forum_repeat_offenders: 1,
      note: "Forum repeat-offender rate over distinct flagged users; NULL until a writer lands.",
    },
  };
}

function makeRow(periodStart: string, generatedAt: string, metrics: CommunityHealthMetrics): CommunityHealthWeeklyRow {
  return {
    period_start: periodStart,
    period_end: `${periodStart.slice(0, 10)}T00:00:00+00:00`,
    metrics,
    generated_at: generatedAt,
  };
}

const V2_ROW = makeRow("2027-01-04T00:00:00+00:00", "2027-01-04T04:45:00+00:00", makeMetrics());
const V1_ROW = makeRow("2026-12-28T00:00:00+00:00", "2026-12-28T04:45:00+00:00", makeMetrics({ v2: false }));

function makeTransparencyMetrics(): TransparencyMetrics {
  return {
    schema_version: 1,
    notices: { listings_received: 30, forum_received: 10, total_received: 40 },
    content_actions: {
      listings_hidden: 5,
      listings_removed: 3,
      warnings_sent: 8,
      forum_posts_removed: 2,
      forum_comments_removed: 4,
      forum_posts_locked: 1,
    },
    suspensions: {
      users_banned: 2,
      forum_users_banned: 1,
      forum_users_muted: 3,
      art24_cause_breakdown: null,
      note: "ART24 breakdown unrecorded.",
    },
    complaints: {
      appeals_received: 6,
      decisions_upheld: 1,
      decisions_rejected: 4,
      decisions_closed: 1,
      pending_at_generation: 2,
    },
    time_to_action: { notice_median_hours: 6, appeal_median_hours: 96 },
    authority_orders: {
      recorded_channel: false,
      information_orders: null,
      injunctions: null,
      note: "Authority orders not recorded.",
    },
  };
}

const NOW_MS = Date.parse("2027-01-05T12:00:00Z");

// ── per-metric display formulas: normal + zero-denominator ──

describe("metric display formulas (normal + zero denominator)", () => {
  test("formatPercent: normal fraction → percent; NULL (empty denominator) → —; real zero stays 0.0%", () => {
    expect(formatPercent(0.25)).toBe("25.0%");
    expect(formatPercent(0)).toBe("0.0%");
    expect(formatPercent(null)).toBe("—");
    expect(formatPercent(undefined)).toBe("—");
  });

  test("formatHours: normal hours → Nh; NULL → —", () => {
    expect(formatHours(8.5)).toBe("8.5h");
    expect(formatHours(0)).toBe("0h");
    expect(formatHours(null)).toBe("—");
  });

  test("formatPer1k: normal rate → number; NULL (no posts in window) → —", () => {
    expect(formatPer1k(12)).toBe("12");
    expect(formatPer1k(null)).toBe("—");
  });

  test("formatCount: counts are honest zeros; NULL is still never shown as 0", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(12)).toBe("12");
    expect(formatCount(null)).toBe("—");
  });

  test("formatUnrecorded: unrecorded renders as 'unrecorded', never 0", () => {
    expect(formatUnrecorded(null)).toBe("unrecorded");
    expect(formatUnrecorded(7)).toBe("7");
  });

  test("KPI tiles: zero-denominator rates render — while counts stay honest", () => {
    const row = makeRow(
      "2027-01-04T00:00:00+00:00",
      "2027-01-04T04:45:00+00:00",
      makeMetrics({ ratesNull: true, latencyNull: true, reversalNull: true }),
    );
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [row] },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    const byId = Object.fromEntries(vm.kpis.map((k) => [k.id, k.value]));
    expect(byId["reports-received"]).toBe("17"); // 12 + 5 — counts, not NULL
    expect(byId["listing-rate-per-1k"]).toBe("—");
    expect(byId["listing-resolution-latency"]).toBe("—");
    expect(byId["appeal-reversal-rate"]).toBe("—");
    expect(byId["appeal-decision-median"]).toBe("—");
  });

  test("KPI tiles: normal week renders formatted values", () => {
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [V2_ROW] },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    const byId = Object.fromEntries(vm.kpis.map((k) => [k.id, k.value]));
    expect(byId["reports-received"]).toBe("17");
    expect(byId["listing-rate-per-1k"]).toBe("12");
    expect(byId["listing-resolution-latency"]).toBe("8.5h");
    expect(byId["appeal-reversal-rate"]).toBe("25.0%");
    expect(byId["appeal-decision-median"]).toBe("120h");
  });
});

// ── mixed v1/v2 rows (HARD requirement) ──

describe("mixed v1/v2 row rendering", () => {
  test("hasV2Blocks distinguishes v1-era rows from v2 rows", () => {
    expect(hasV2Blocks(V2_ROW.metrics)).toBe(true);
    expect(hasV2Blocks(V1_ROW.metrics)).toBe(false);
  });

  test("v2 charts on a mixed range: v1 weeks are null points + coverage note, never recomputed", () => {
    // DESC order (wrapper contract): latest v2 week first, older v1 week after.
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [V2_ROW, V1_ROW] },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    const enforcement = vm.charts.find((c) => c.id === "enforcement-rate")!;
    expect(enforcement.isV2).toBe(true);
    expect(enforcement.v2Partial).toBe(true);
    expect(enforcement.note).toContain("schema_version 2");
    const listingPoints = enforcement.series.find((s) => s.surface === "listing")!.points;
    // Chronological: v1 week first (null — block absent), v2 week second (0.4).
    expect(listingPoints[0]?.value).toBeNull();
    expect(listingPoints[1]?.value).toBe(0.4);

    const firstResponse = vm.charts.find((c) => c.id === "first-response")!;
    const forumPoints = firstResponse.series.find((s) => s.surface === "forum")!.points;
    // Forum side NULL-by-design even in v2 rows (no production writer).
    expect(forumPoints.every((p) => p.value === null)).toBe(true);

    const repeat = vm.charts.find((c) => c.id === "repeat-offenders")!;
    expect(repeat.v2Partial).toBe(true);
  });

  test("v1-only range: every v2 chart is fully null with the coverage note", () => {
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [V1_ROW] },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    for (const id of ["enforcement-rate", "first-response", "repeat-offenders"]) {
      const chart = vm.charts.find((c) => c.id === id)!;
      expect(chart.v2Partial).toBe(true);
      expect(chart.note).toContain("schema_version 2");
      expect(chart.series.every((s) => s.points.every((p) => p.value === null))).toBe(true);
    }
  });

  test("all 7 charts present with v1-only rows (metric set complete, honest gaps)", () => {
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [V1_ROW] },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    expect(vm.charts.map((c) => c.id)).toEqual([
      "reports-received",
      "rate-per-1k",
      "resolution-latency",
      "enforcement-rate",
      "first-response",
      "appeal-reversal",
      "repeat-offenders",
    ]);
  });
});

// ── stale / empty / error rules ──

describe("stale, empty and error rules", () => {
  test("isStaleWeek: >10 days stale; fresh week not stale; missing stamp stale", () => {
    expect(isStaleWeek("2026-12-20T04:45:00+00:00", NOW_MS)).toBe(true); // 16 days
    expect(isStaleWeek("2026-12-30T04:45:00+00:00", NOW_MS)).toBe(false); // 6 days
    expect(isStaleWeek(null, NOW_MS)).toBe(true);
    expect(STALE_AFTER_DAYS).toBe(10);
  });

  test("stale badge set when latest generated_at is old", () => {
    const staleRow = makeRow("2026-12-14T00:00:00+00:00", "2026-12-14T04:45:00+00:00", makeMetrics());
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [staleRow] },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    expect(vm.stale).toBe(true);
  });

  test("zero rows → empty panel state, never fabricated zeros", () => {
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [] },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    expect(vm.empty).toBe(true);
    expect(vm.kpis).toHaveLength(0);
    expect(vm.charts).toHaveLength(0);
    expect(vm.error).toBeNull();
  });

  test("weekly RPC error → error state (never a silent empty)", () => {
    const vm = buildCommunityHealthViewModel({
      weekly: {
        success: false,
        error: { code: "DATABASE_ERROR", message: "Community health unavailable: weekly snapshots failed to load" },
      },
      snapshot: { success: true, data: null },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    expect(vm.error).toContain("Community health unavailable");
    expect(vm.empty).toBe(false);
  });

  test("transparency panel: authority orders + ART24 render 'unrecorded', not zero", () => {
    const snapshot: TransparencySnapshotRow = {
      period_start: "2026-10-01T00:00:00+00:00",
      period_end: "2026-12-31T00:00:00+00:00",
      metrics: makeTransparencyMetrics(),
      generated_at: "2027-01-05T04:15:00+00:00",
    };
    const vm = buildCommunityHealthViewModel({
      weekly: { success: true, data: [V2_ROW] },
      snapshot: { success: true, data: snapshot },
      qtd: { success: true, data: null },
      nowMs: NOW_MS,
    });
    expect(vm.transparency?.art24Cause).toBe("unrecorded");
    expect(vm.transparency?.authorityOrders).toBe("unrecorded");
    expect(vm.transparency?.noticesTotal).toBe("40");
    expect(vm.transparency?.appealMedianHours).toBe("96h");
  });
});

// ── helpers ──

describe("helpers", () => {
  test("formatPeriodLabel: ISO stamp → 'Mon D'", () => {
    expect(formatPeriodLabel("2026-12-21T00:00:00+00:00")).toBe("Dec 21");
    expect(formatPeriodLabel("garbage")).toBe("garbage");
  });

  test("currentQuarterWindow: Jan 5 → Q1 start, end = now", () => {
    const w = currentQuarterWindow(new Date(NOW_MS));
    expect(w.start).toBe("2027-01-01T00:00:00.000Z");
    expect(w.end).toBe(new Date(NOW_MS).toISOString());
  });
});

// ── RPC fetcher contracts (service_role-only wrappers) ──

describe("RPC fetchers", () => {
  beforeEach(() => {
    rpcCalls.length = 0;
    rpcResponse = { data: null, error: null };
    isAdmin = true;
  });

  afterEach(() => {
    rpcCalls.length = 0;
  });

  test("getCommunityHealthWeekly: non-admin never reaches the RPC", async () => {
    isAdmin = false;
    await expect(getCommunityHealthWeekly(12)).rejects.toThrow("Admin access required");
    expect(rpcCalls).toHaveLength(0);
  });

  test("getCommunityHealthWeekly: happy path returns rows; wrapper error → DATABASE_ERROR", async () => {
    rpcResponse = { data: [V2_ROW], error: null };
    const ok = await getCommunityHealthWeekly(12);
    expect(ok.success).toBe(true);
    expect(rpcCalls[0]?.name).toBe("get_community_health_weekly");
    expect(rpcCalls[0]?.args).toEqual({ p_limit: 12 });

    rpcResponse = { data: null, error: { message: "permission denied" } };
    const bad = await getCommunityHealthWeekly(12);
    expect(bad.success).toBe(false);
    expect(bad.success === false && bad.error.code).toBe("DATABASE_ERROR");

    // Non-array shape → contract violation surfaces, never half-parsed.
    rpcResponse = { data: { not: "an array" }, error: null };
    const weird = await getCommunityHealthWeekly(12);
    expect(weird.success).toBe(false);
  });

  test("getLatestTransparencySnapshot: NULL when no snapshot; shape violation surfaces", async () => {
    rpcResponse = { data: null, error: null };
    const none = await getLatestTransparencySnapshot();
    expect(none.success).toBe(true);
    expect(none.success === true && none.data).toBeNull();
    expect(rpcCalls[0]?.name).toBe("get_latest_transparency_snapshot");

    rpcResponse = { data: { wrong: "shape" }, error: null };
    const bad = await getLatestTransparencySnapshot();
    expect(bad.success).toBe(false);
  });

  test("getTransparencyReportCurrentQuarter: computes the current-quarter window", async () => {
    rpcResponse = { data: makeTransparencyMetrics(), error: null };
    const ok = await getTransparencyReportCurrentQuarter(new Date(NOW_MS));
    expect(ok.success).toBe(true);
    expect(rpcCalls[0]?.name).toBe("compute_transparency_report");
    const args = rpcCalls[0]?.args as { p_start: string; p_end: string };
    expect(args.p_start).toBe("2027-01-01T00:00:00.000Z");
    expect(Date.parse(args.p_end)).toBeGreaterThan(Date.parse(args.p_start));
  });
});
