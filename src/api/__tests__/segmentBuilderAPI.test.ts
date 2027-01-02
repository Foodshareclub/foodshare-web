/**
 * Segment Builder API — core (happy-path) tests
 *
 * Mocks only the module's real dependencies: `@/lib/supabase/client`
 * (`supabase.from`) and `@/lib/logger` (`createLogger`). The module has no
 * fetch/axios/env/auth surface, so no network layer is mocked. The fake
 * PostgREST builder is chainable, records every filter call, and is
 * thenable: awaiting it resolves to the per-test configured
 * `{ count, data, error }`, mirroring how the module destructures the
 * awaited query. `applySegmentFilters` is non-exported and is exercised
 * indirectly through these recorded builder calls.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import type { SegmentFilters } from "@/types/campaign.types";

// =============================================================================
// Fake PostgREST builder
// =============================================================================

type CallRecord = [string, ...unknown[]];

const calls: CallRecord[] = [];
const fromCalls: string[] = [];
let nextResult: { count?: number | null; data?: unknown; error?: unknown } = { count: 0, data: [], error: null };

class FakeBuilder {
  select(...args: unknown[]): this {
    calls.push(["select", ...args]);
    return this;
  }
  eq(...args: unknown[]): this {
    calls.push(["eq", ...args]);
    return this;
  }
  gte(...args: unknown[]): this {
    calls.push(["gte", ...args]);
    return this;
  }
  lte(...args: unknown[]): this {
    calls.push(["lte", ...args]);
    return this;
  }
  in(...args: unknown[]): this {
    calls.push(["in", ...args]);
    return this;
  }
  contains(...args: unknown[]): this {
    calls.push(["contains", ...args]);
    return this;
  }
  limit(...args: unknown[]): this {
    calls.push(["limit", ...args]);
    return this;
  }
  then(
    onFulfilled?: ((value: { count: number | null; data: unknown; error: unknown }) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ): Promise<unknown> {
    const result = {
      count: nextResult.count ?? null,
      data: nextResult.data ?? null,
      error: nextResult.error ?? null,
    };
    return Promise.resolve(result).then(onFulfilled as never, onRejected as never);
  }
}

const from = (table: string): FakeBuilder => {
  fromCalls.push(table);
  return new FakeBuilder();
};

const loggerError = mock((_message: string, _error: unknown) => {});

mock.module("@/lib/supabase/client", () => ({ supabase: { from } }));
mock.module("@/lib/logger", () => ({ createLogger: () => ({ error: loggerError }) }));

const { calculateSegmentSize, getSampleMembers, buildSegmentQuery, validateSegmentFilters, segmentBuilderAPI } =
  await import("../segmentBuilderAPI");

afterEach(() => {
  calls.length = 0;
  fromCalls.length = 0;
  nextResult = { count: 0, data: [], error: null };
  loggerError.mockClear();
});

// =============================================================================
// Helpers
// =============================================================================

function resolveWith(result: { count?: number | null; data?: unknown; error?: unknown }): void {
  nextResult = { ...result };
}

/** ISO string for `days` calendar days before the given epoch-ms instant. */
function daysAgoISO(epochMs: number, days: number): string {
  const date = new Date(epochMs);
  date.setDate(date.getDate() - days);
  return date.toISOString();
}

function fullMemberRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "cust-1",
    profile_id: "prof-1",
    customer_type: "donor",
    lifecycle_stage: "active",
    engagement_score: 80,
    churn_risk_score: 10,
    ltv_score: 65,
    total_interactions: 42,
    last_interaction_at: "2026-12-01T00:00:00.000Z",
    profiles: [
      {
        first_name: "Jane",
        second_name: "Doe",
        email: "jane@example.com",
        avatar_url: "https://example.com/jane.png",
      },
    ],
    profile_stats: [{ items_shared: 12, items_received: 3, rating_average: 4.5 }],
    crm_customer_tag_assignments: [
      { tag: [{ id: "t1", name: "Volunteer", color: "#ffffff" }] },
      { tag: [{ id: "t2", name: "Donor", color: "#000000" }] },
    ],
    ...overrides,
  };
}

// =============================================================================
// Exports
// =============================================================================

describe("Exports", () => {
  it("exports all four functions", () => {
    expect(typeof calculateSegmentSize).toBe("function");
    expect(typeof getSampleMembers).toBe("function");
    expect(typeof buildSegmentQuery).toBe("function");
    expect(typeof validateSegmentFilters).toBe("function");
  });

  it("segmentBuilderAPI namespace aggregates the same function references", () => {
    expect(segmentBuilderAPI.calculateSegmentSize).toBe(calculateSegmentSize);
    expect(segmentBuilderAPI.getSampleMembers).toBe(getSampleMembers);
    expect(segmentBuilderAPI.buildSegmentQuery).toBe(buildSegmentQuery);
    expect(segmentBuilderAPI.validateSegmentFilters).toBe(validateSegmentFilters);
  });
});

// =============================================================================
// calculateSegmentSize
// =============================================================================

describe("calculateSegmentSize", () => {
  it("queries crm_customers with a head count and no extra filters for {}", async () => {
    resolveWith({ count: 42 });
    const result = await calculateSegmentSize({});
    expect(fromCalls).toEqual(["crm_customers"]);
    expect(calls).toEqual([
      ["select", "id", { count: "exact", head: true }],
      ["eq", "is_archived", false],
    ]);
    expect(result).toEqual({ data: 42, error: null });
    expect(loggerError).not.toHaveBeenCalled();
  });

  it("maps count 0 to data 0", async () => {
    resolveWith({ count: 0 });
    expect(await calculateSegmentSize({})).toEqual({ data: 0, error: null });
  });

  it("maps a null count to data 0", async () => {
    resolveWith({ count: null });
    expect(await calculateSegmentSize({})).toEqual({ data: 0, error: null });
  });

  it("chains eq for a specific customer_type and lifecycle_stage", async () => {
    resolveWith({ count: 1 });
    await calculateSegmentSize({ customer_type: "donor", lifecycle_stage: "champion" });
    expect(calls).toContainEqual(["eq", "customer_type", "donor"]);
    expect(calls).toContainEqual(["eq", "lifecycle_stage", "champion"]);
  });

  it('skips eq calls for "all" customer_type and lifecycle_stage', async () => {
    resolveWith({ count: 1 });
    await calculateSegmentSize({ customer_type: "all", lifecycle_stage: "all" });
    expect(calls).toEqual([
      ["select", "id", { count: "exact", head: true }],
      ["eq", "is_archived", false],
    ]);
  });

  it("chains gte/lte for all three score ranges", async () => {
    resolveWith({ count: 1 });
    await calculateSegmentSize({
      engagement_score: { min: 10, max: 90 },
      churn_risk_score: { min: 0, max: 30 },
      ltv_score: { min: 20, max: 80 },
    });
    expect(calls).toContainEqual(["gte", "engagement_score", 10]);
    expect(calls).toContainEqual(["lte", "engagement_score", 90]);
    expect(calls).toContainEqual(["gte", "churn_risk_score", 0]);
    expect(calls).toContainEqual(["lte", "churn_risk_score", 30]);
    expect(calls).toContainEqual(["gte", "ltv_score", 20]);
    expect(calls).toContainEqual(["lte", "ltv_score", 80]);
  });

  it("chains only the present bound of a score range", async () => {
    resolveWith({ count: 1 });
    await calculateSegmentSize({ engagement_score: { min: 55 } });
    expect(calls).toContainEqual(["gte", "engagement_score", 55]);
    expect(calls.some((call) => call[0] === "lte" && call[1] === "engagement_score")).toBe(false);
  });

  it("chains gte/lte on created_at for the created date range", async () => {
    resolveWith({ count: 1 });
    await calculateSegmentSize({ created_after: "2026-01-01", created_before: "2026-06-30" });
    expect(calls).toContainEqual(["gte", "created_at", "2026-01-01"]);
    expect(calls).toContainEqual(["lte", "created_at", "2026-06-30"]);
  });

  it("translates last_interaction bounds to ISO dates relative to now", async () => {
    resolveWith({ count: 1 });
    const before = Date.now();
    await calculateSegmentSize({ last_interaction: { days_ago_min: 7, days_ago_max: 30 } });
    const after = Date.now();

    const lteCall = calls.find((call) => call[0] === "lte" && call[1] === "last_interaction_at");
    const gteCall = calls.find((call) => call[0] === "gte" && call[1] === "last_interaction_at");
    expect(lteCall).toBeDefined();
    expect(gteCall).toBeDefined();

    // days_ago_min -> lte(now - min days); days_ago_max -> gte(now - max days).
    // The call happens between `before` and `after`, and daysAgo() moves
    // forward with its argument, so each ISO argument must fall inside the
    // corresponding [daysAgo(before), daysAgo(after)] window.
    const lteArg = lteCall?.[2] as string;
    expect(lteArg >= daysAgoISO(before, 7)).toBe(true);
    expect(lteArg <= daysAgoISO(after, 7)).toBe(true);
    const gteArg = gteCall?.[2] as string;
    expect(gteArg >= daysAgoISO(before, 30)).toBe(true);
    expect(gteArg <= daysAgoISO(after, 30)).toBe(true);
  });

  it("adds no builder calls for JOIN-only filters (items, tags, reputation, trust)", async () => {
    resolveWith({ count: 1 });
    await calculateSegmentSize({
      items_shared: { min: 1, max: 10 },
      items_received: { min: 0, max: 5 },
      tags: ["t1", "t2"],
      tags_operator: "AND",
      reputation_score: { min: 10 },
      trust_level: [1, 2],
    });
    expect(calls).toEqual([
      ["select", "id", { count: "exact", head: true }],
      ["eq", "is_archived", false],
    ]);
  });
});

// =============================================================================
// getSampleMembers
// =============================================================================

describe("getSampleMembers", () => {
  it("uses the default limit of 10 and selects the embedded relations", async () => {
    resolveWith({ data: [] });
    const result = await getSampleMembers({});
    expect(result).toEqual({ data: [], error: null });
    expect(fromCalls).toEqual(["crm_customers"]);
    expect(calls).toContainEqual(["eq", "is_archived", false]);
    expect(calls).toContainEqual(["limit", 10]);

    const selectCall = calls.find((call) => call[0] === "select");
    const selectString = selectCall?.[1] as string;
    expect(selectString).toContain("id");
    expect(selectString).toContain("profiles:profile_id");
    expect(selectString).toContain("profile_stats:profile_id");
    expect(selectString).toContain("crm_customer_tag_assignments");
  });

  it("honours an explicit limit", async () => {
    resolveWith({ data: [] });
    await getSampleMembers({}, 25);
    expect(calls).toContainEqual(["limit", 25]);
  });

  it("applies filters through the shared filter chain", async () => {
    resolveWith({ data: [] });
    await getSampleMembers({ customer_type: "receiver", engagement_score: { min: 40 } });
    expect(calls).toContainEqual(["eq", "customer_type", "receiver"]);
    expect(calls).toContainEqual(["gte", "engagement_score", 40]);
    expect(calls).toContainEqual(["limit", 10]);
  });

  it("transforms a full row field-by-field", async () => {
    resolveWith({ data: [fullMemberRow()] });
    const result = await getSampleMembers({});
    expect(result).toEqual({
      data: [
        {
          customer_id: "cust-1",
          profile_id: "prof-1",
          full_name: "Jane Doe",
          email: "jane@example.com",
          avatar_url: "https://example.com/jane.png",
          customer_type: "donor",
          lifecycle_stage: "active",
          engagement_score: 80,
          churn_risk_score: 10,
          ltv_score: 65,
          items_shared: 12,
          items_received: 3,
          rating_average: 4.5,
          tags: [
            { id: "t1", name: "Volunteer", color: "#ffffff" },
            { id: "t2", name: "Donor", color: "#000000" },
          ],
          total_interactions: 42,
          last_interaction_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      error: null,
    });
  });

  it("joins a first-name-only profile without a trailing space and defaults nulls", async () => {
    resolveWith({
      data: [
        fullMemberRow({
          profiles: [{ first_name: "Jane", second_name: null, email: null, avatar_url: null }],
          profile_stats: [],
          crm_customer_tag_assignments: [],
          engagement_score: null,
          churn_risk_score: null,
          ltv_score: null,
          total_interactions: null,
        }),
      ],
    });
    const result = await getSampleMembers({});
    expect(result.data?.[0]).toMatchObject({
      full_name: "Jane",
      email: "",
      avatar_url: null,
      engagement_score: 0,
      churn_risk_score: 0,
      ltv_score: 0,
      items_shared: 0,
      items_received: 0,
      rating_average: null,
      tags: [],
      total_interactions: 0,
    });
  });

  it("defaults to Unknown/empty/null/zeros when embedded arrays are empty", async () => {
    resolveWith({
      data: [
        fullMemberRow({
          profiles: [],
          profile_stats: [],
          crm_customer_tag_assignments: [],
          last_interaction_at: null,
        }),
      ],
    });
    const result = await getSampleMembers({});
    expect(result.data?.[0]).toMatchObject({
      full_name: "Unknown",
      email: "",
      avatar_url: null,
      items_shared: 0,
      items_received: 0,
      rating_average: null,
      tags: [],
      last_interaction_at: null,
    });
  });
});

// =============================================================================
// buildSegmentQuery
// =============================================================================

describe("buildSegmentQuery", () => {
  it("returns only the base condition for {}", () => {
    expect(buildSegmentQuery({})).toBe("SELECT * FROM crm_customers WHERE is_archived = false");
  });

  it("appends customer_type and lifecycle_stage", () => {
    expect(buildSegmentQuery({ customer_type: "donor", lifecycle_stage: "active" })).toBe(
      "SELECT * FROM crm_customers WHERE is_archived = false AND customer_type = 'donor' AND lifecycle_stage = 'active'",
    );
  });

  it('omits "all" customer_type and lifecycle_stage', () => {
    expect(buildSegmentQuery({ customer_type: "all", lifecycle_stage: "all" })).toBe(
      "SELECT * FROM crm_customers WHERE is_archived = false",
    );
  });

  it("emits each score bound independently, including min 0", () => {
    const query = buildSegmentQuery({
      engagement_score: { min: 0 },
      churn_risk_score: { max: 30 },
      ltv_score: { min: 10, max: 90 },
    });
    expect(query).toContain("engagement_score >= 0");
    expect(query).not.toContain("engagement_score <=");
    expect(query).toContain("churn_risk_score <= 30");
    expect(query).not.toContain("churn_risk_score >=");
    expect(query).toContain("ltv_score >= 10");
    expect(query).toContain("ltv_score <= 90");
  });

  it("emits both last_interaction bounds as NOW() interval comparisons", () => {
    const query = buildSegmentQuery({ last_interaction: { days_ago_min: 7, days_ago_max: 30 } });
    expect(query).toContain("last_interaction_at <= NOW() - INTERVAL '7 days'");
    expect(query).toContain("last_interaction_at >= NOW() - INTERVAL '30 days'");
  });

  it("renders tags as a comment, defaulting the operator to OR", () => {
    expect(buildSegmentQuery({ tags: ["t1", "t2"] })).toContain(
      "/* Tag filter (OR): t1, t2 (requires JOIN with crm_customer_tag_assignments) */",
    );
  });

  it("renders tags with an explicit AND operator", () => {
    expect(buildSegmentQuery({ tags: ["t1"], tags_operator: "AND" })).toContain("/* Tag filter (AND): t1");
  });

  it("omits the tag comment for an empty tags array", () => {
    expect(buildSegmentQuery({ tags: [] })).not.toContain("Tag filter");
  });

  it("renders items, reputation, trust_level and custom_sql as comments only", () => {
    const query = buildSegmentQuery({
      items_shared: { min: 1 },
      items_received: { max: 5 },
      reputation_score: { min: 10, max: 90 },
      trust_level: [1, 2],
      custom_sql: "AND foo = 'bar'",
    });
    expect(query).toContain("/* Items shared filter (requires JOIN with profile_stats) */");
    expect(query).toContain("/* Items received filter (requires JOIN with profile_stats) */");
    expect(query).toContain("/* Reputation score filter (requires JOIN with forum_user_stats) */");
    expect(query).toContain("/* Trust level filter: 1, 2 (requires JOIN with forum_user_stats) */");
    expect(query).toContain("/* Custom SQL: AND foo = 'bar' */");
    expect(query).not.toContain("items_shared >=");
    expect(query).not.toContain("reputation_score >=");
  });

  it("quotes the created date range", () => {
    const query = buildSegmentQuery({ created_after: "2026-01-01", created_before: "2026-06-30" });
    expect(query).toContain("created_at >= '2026-01-01'");
    expect(query).toContain("created_at <= '2026-06-30'");
  });

  it("emits a kitchen-sink query in source order", () => {
    const query = buildSegmentQuery({
      customer_type: "donor",
      lifecycle_stage: "active",
      engagement_score: { min: 10, max: 90 },
      churn_risk_score: { min: 0, max: 30 },
      ltv_score: { min: 20, max: 80 },
      items_shared: { min: 1 },
      items_received: { min: 0 },
      last_interaction: { days_ago_min: 7, days_ago_max: 30 },
      tags: ["t1"],
      reputation_score: { min: 10 },
      trust_level: [2],
      created_after: "2026-01-01",
      created_before: "2026-06-30",
      custom_sql: "AND x = 1",
    });
    const ordered = [
      "is_archived = false",
      "customer_type = 'donor'",
      "lifecycle_stage = 'active'",
      "engagement_score >= 10",
      "engagement_score <= 90",
      "churn_risk_score >= 0",
      "churn_risk_score <= 30",
      "ltv_score >= 20",
      "ltv_score <= 80",
      "Items shared filter",
      "Items received filter",
      "last_interaction_at <= NOW()",
      "last_interaction_at >= NOW()",
      "Tag filter",
      "Reputation score filter",
      "Trust level filter",
      "created_at >= '2026-01-01'",
      "created_at <= '2026-06-30'",
      "Custom SQL",
    ];
    const indices = ordered.map((fragment) => query.indexOf(fragment));
    expect(indices.every((index) => index >= 0)).toBe(true);
    expect(indices).toEqual([...indices].sort((a, b) => a - b));
  });
});

// =============================================================================
// validateSegmentFilters (happy paths)
// =============================================================================

describe("validateSegmentFilters", () => {
  it("accepts {}", () => {
    expect(validateSegmentFilters({})).toEqual({ valid: true, errors: [] });
  });

  it("accepts every valid enum value", () => {
    for (const customer_type of ["donor", "receiver", "both", "all"] as const) {
      expect(validateSegmentFilters({ customer_type }).valid).toBe(true);
    }
    for (const lifecycle_stage of ["lead", "active", "champion", "at_risk", "churned", "all"] as const) {
      expect(validateSegmentFilters({ lifecycle_stage }).valid).toBe(true);
    }
    for (const tags_operator of ["AND", "OR"] as const) {
      expect(validateSegmentFilters({ tags_operator }).valid).toBe(true);
    }
  });

  it("accepts score bounds 0 and 100 for all three score types", () => {
    expect(
      validateSegmentFilters({
        engagement_score: { min: 0, max: 100 },
        churn_risk_score: { min: 0, max: 100 },
        ltv_score: { min: 0, max: 100 },
      }),
    ).toEqual({ valid: true, errors: [] });
  });

  it("accepts min === max for score ranges", () => {
    expect(validateSegmentFilters({ engagement_score: { min: 50, max: 50 } }).valid).toBe(true);
  });

  it("accepts items ranges at 0", () => {
    expect(validateSegmentFilters({ items_shared: { min: 0, max: 0 }, items_received: { min: 0, max: 0 } }).valid).toBe(
      true,
    );
  });

  it("accepts days_ago_min === days_ago_max", () => {
    expect(validateSegmentFilters({ last_interaction: { days_ago_min: 7, days_ago_max: 7 } }).valid).toBe(true);
  });

  it("accepts equal created_after and created_before", () => {
    expect(validateSegmentFilters({ created_after: "2026-01-01", created_before: "2026-01-01" }).valid).toBe(true);
  });

  it("accumulates multiple simultaneous faults instead of failing on the first", () => {
    const filters = {
      customer_type: "invalid",
      lifecycle_stage: "bogus",
      engagement_score: { min: 150 },
    } as unknown as SegmentFilters;
    const result = validateSegmentFilters(filters);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThanOrEqual(3);
    expect(result.errors.some((error) => error.startsWith("Invalid customer_type"))).toBe(true);
    expect(result.errors.some((error) => error.startsWith("Invalid lifecycle_stage"))).toBe(true);
    expect(result.errors).toContain("engagement_score.min must be between 0 and 100");
  });
});
