/**
 * Segment Builder API — error / edge-case tests
 *
 * Companion to `segmentBuilderAPI.test.ts` (happy paths). Mocks only the
 * module's real dependencies: `@/lib/supabase/client` (`supabase.from`) and
 * `@/lib/logger` (`createLogger`). The module has no fetch/axios/env/auth
 * surface, so there is no HTTP, token, abort, or timeout layer to exercise:
 * the non-2xx equivalent here is a resolved builder result carrying an
 * `{ error }`, and the network-failure equivalent is a rejecting `then`.
 *
 * The contract pinned throughout: the two async exports never reject. A
 * resolved `{ error }` and a thrown/rejected query both surface as
 * `{ data: null, error }` with exactly one `logger.error` call. Pure-function
 * quirks (unescaped SQL interpolation, `||` falsy traps, validation gaps) are
 * pinned as current behavior, not fixed.
 */
import { afterEach, describe, expect, it, mock } from "bun:test";
import type { SegmentFilters } from "@/types/campaign.types";

// =============================================================================
// Fake PostgREST builder (chainable, thenable, failure-capable)
// =============================================================================

type CallRecord = [string, ...unknown[]];

const calls: CallRecord[] = [];
const fromCalls: string[] = [];
let nextResult: { count?: number | null; data?: unknown; error?: unknown } = { count: 0, data: [], error: null };
let rejectWith: unknown = null;
let throwOn: string | null = null;
let throwError: unknown = null;
let fromThrows: unknown = null;

function maybeThrow(method: string): void {
  if (throwOn === method) {
    throw throwError ?? new Error(`FakeBuilder.${method} threw`);
  }
}

class FakeBuilder {
  select(...args: unknown[]): this {
    maybeThrow("select");
    calls.push(["select", ...args]);
    return this;
  }
  eq(...args: unknown[]): this {
    maybeThrow("eq");
    calls.push(["eq", ...args]);
    return this;
  }
  gte(...args: unknown[]): this {
    maybeThrow("gte");
    calls.push(["gte", ...args]);
    return this;
  }
  lte(...args: unknown[]): this {
    maybeThrow("lte");
    calls.push(["lte", ...args]);
    return this;
  }
  in(...args: unknown[]): this {
    maybeThrow("in");
    calls.push(["in", ...args]);
    return this;
  }
  contains(...args: unknown[]): this {
    maybeThrow("contains");
    calls.push(["contains", ...args]);
    return this;
  }
  limit(...args: unknown[]): this {
    maybeThrow("limit");
    calls.push(["limit", ...args]);
    return this;
  }
  then(
    onFulfilled?: ((value: { count: number | null; data: unknown; error: unknown }) => unknown) | null,
    onRejected?: ((reason: unknown) => unknown) | null,
  ): Promise<unknown> {
    if (rejectWith !== null) {
      return Promise.reject(rejectWith).then(onFulfilled as never, onRejected as never);
    }
    const result = {
      count: nextResult.count ?? null,
      data: nextResult.data ?? null,
      error: nextResult.error ?? null,
    };
    return Promise.resolve(result).then(onFulfilled as never, onRejected as never);
  }
}

const from = (table: string): FakeBuilder => {
  if (fromThrows !== null) {
    throw fromThrows;
  }
  fromCalls.push(table);
  return new FakeBuilder();
};

const loggerError = mock((_message: string, _error: unknown) => {});

mock.module("@/lib/supabase/client", () => ({ supabase: { from } }));
mock.module("@/lib/logger", () => ({ createLogger: () => ({ error: loggerError }) }));

const { calculateSegmentSize, getSampleMembers, buildSegmentQuery, validateSegmentFilters } =
  await import("../segmentBuilderAPI");

afterEach(() => {
  calls.length = 0;
  fromCalls.length = 0;
  nextResult = { count: 0, data: [], error: null };
  rejectWith = null;
  throwOn = null;
  throwError = null;
  fromThrows = null;
  loggerError.mockClear();
});

// =============================================================================
// Helpers
// =============================================================================

function resolveWith(result: { count?: number | null; data?: unknown; error?: unknown }): void {
  nextResult = { ...result };
}

function memberRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    crm_customer_tag_assignments: [{ tag: [{ id: "t1", name: "Volunteer", color: "#ffffff" }] }],
    ...overrides,
  };
}

function asFilters(value: unknown): SegmentFilters {
  return value as SegmentFilters;
}

// =============================================================================
// Async failure shape — calculateSegmentSize
// =============================================================================

describe("calculateSegmentSize — error handling", () => {
  it("resolves (never rejects) with {data: null, error} when the query resolves an error", async () => {
    const sentinel = { message: "relation does not exist", code: "42P01" };
    resolveWith({ error: sentinel });
    await expect(calculateSegmentSize({})).resolves.toEqual({ data: null, error: sentinel });
    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError).toHaveBeenCalledWith("Error calculating segment size", sentinel);
  });

  it("preserves a string error verbatim from a resolved {error}", async () => {
    resolveWith({ error: "boom" });
    await expect(calculateSegmentSize({})).resolves.toEqual({ data: null, error: "boom" });
    expect(loggerError).toHaveBeenCalledWith("Error calculating segment size", "boom");
  });

  it("catches a rejected query (network failure) and returns the thrown error", async () => {
    const networkError = new Error("network unreachable");
    rejectWith = networkError;
    await expect(calculateSegmentSize({})).resolves.toEqual({ data: null, error: networkError });
    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError).toHaveBeenCalledWith("Error calculating segment size", networkError);
  });

  it("catches a synchronous throw from a builder method", async () => {
    const syncError = new Error("builder blew up in eq");
    throwOn = "eq";
    throwError = syncError;
    await expect(calculateSegmentSize({})).resolves.toEqual({ data: null, error: syncError });
    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError).toHaveBeenCalledWith("Error calculating segment size", syncError);
  });

  it("catches a synchronous throw from supabase.from", async () => {
    const fromError = new Error("client not initialized");
    fromThrows = fromError;
    await expect(calculateSegmentSize({})).resolves.toEqual({ data: null, error: fromError });
    expect(loggerError).toHaveBeenCalledTimes(1);
  });

  it("catches an undefined filters argument instead of throwing", async () => {
    resolveWith({ count: 1 });
    const result = await calculateSegmentSize(undefined as unknown as SegmentFilters);
    expect(result.data).toBeNull();
    expect(result.error).toBeInstanceOf(TypeError);
    expect(loggerError).toHaveBeenCalledTimes(1);
  });

  it("does not log on a successful count even when error is explicitly null", async () => {
    resolveWith({ count: 7, error: null });
    await expect(calculateSegmentSize({})).resolves.toEqual({ data: 7, error: null });
    expect(loggerError).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Async failure shape — getSampleMembers
// =============================================================================

describe("getSampleMembers — error handling", () => {
  it("resolves (never rejects) with {data: null, error} when the query resolves an error", async () => {
    const sentinel = { message: "permission denied for table crm_customers", code: "42501" };
    resolveWith({ error: sentinel });
    await expect(getSampleMembers({})).resolves.toEqual({ data: null, error: sentinel });
    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError).toHaveBeenCalledWith("Error fetching sample members", sentinel);
  });

  it("catches a rejected query (network failure) and returns the thrown error", async () => {
    const networkError = new Error("socket hang up");
    rejectWith = networkError;
    await expect(getSampleMembers({})).resolves.toEqual({ data: null, error: networkError });
    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError).toHaveBeenCalledWith("Error fetching sample members", networkError);
  });

  it("catches a synchronous throw from limit()", async () => {
    const syncError = new Error("limit exploded");
    throwOn = "limit";
    throwError = syncError;
    await expect(getSampleMembers({})).resolves.toEqual({ data: null, error: syncError });
    expect(loggerError).toHaveBeenCalledTimes(1);
  });

  it("catches a synchronous throw from a filter builder method", async () => {
    const syncError = new Error("gte exploded");
    throwOn = "gte";
    throwError = syncError;
    await expect(getSampleMembers({ engagement_score: { min: 10 } })).resolves.toEqual({
      data: null,
      error: syncError,
    });
    expect(loggerError).toHaveBeenCalledTimes(1);
  });

  it("catches an undefined filters argument instead of throwing", async () => {
    resolveWith({ data: [] });
    const result = await getSampleMembers(undefined as unknown as SegmentFilters);
    expect(result.data).toBeNull();
    expect(result.error).toBeInstanceOf(TypeError);
    expect(loggerError).toHaveBeenCalledTimes(1);
  });

  it("passes limit 0 through unclamped (no validation of limit)", async () => {
    resolveWith({ data: [] });
    await expect(getSampleMembers({}, 0)).resolves.toEqual({ data: [], error: null });
    expect(calls).toContainEqual(["limit", 0]);
  });

  it("passes a negative limit through unclamped (no validation of limit)", async () => {
    resolveWith({ data: [] });
    await expect(getSampleMembers({}, -1)).resolves.toEqual({ data: [], error: null });
    expect(calls).toContainEqual(["limit", -1]);
  });
});

// =============================================================================
// getSampleMembers — malformed / empty payloads
// =============================================================================

describe("getSampleMembers — malformed payloads", () => {
  it("maps data: null to an empty array without logging", async () => {
    resolveWith({ data: null });
    await expect(getSampleMembers({})).resolves.toEqual({ data: [], error: null });
    expect(loggerError).not.toHaveBeenCalled();
  });

  it("defaults when profiles is null, profile_stats is missing, and assignments are undefined", async () => {
    resolveWith({
      data: [
        memberRow({
          profiles: null,
          profile_stats: undefined,
          crm_customer_tag_assignments: undefined,
        }),
      ],
    });
    const result = await getSampleMembers({});
    expect(result).toEqual({
      data: [
        {
          customer_id: "cust-1",
          profile_id: "prof-1",
          full_name: "Unknown",
          email: "",
          avatar_url: null,
          customer_type: "donor",
          lifecycle_stage: "active",
          engagement_score: 80,
          churn_risk_score: 10,
          ltv_score: 65,
          items_shared: 0,
          items_received: 0,
          rating_average: null,
          tags: [],
          total_interactions: 42,
          last_interaction_at: "2026-12-01T00:00:00.000Z",
        },
      ],
      error: null,
    });
    expect(loggerError).not.toHaveBeenCalled();
  });

  it("filters out assignments whose tag is an empty array or undefined", async () => {
    resolveWith({
      data: [
        memberRow({
          crm_customer_tag_assignments: [
            { tag: [] },
            { tag: undefined },
            { tag: [{ id: "t9", name: "Kept", color: "#123456" }] },
          ],
        }),
      ],
    });
    const result = await getSampleMembers({});
    expect(result.data?.[0]?.tags).toEqual([{ id: "t9", name: "Kept", color: "#123456" }]);
    expect(result.error).toBeNull();
  });

  it("pins the || null quirk: rating_average 0 becomes null", async () => {
    resolveWith({
      data: [memberRow({ profile_stats: [{ items_shared: 0, items_received: 0, rating_average: 0 }] })],
    });
    const result = await getSampleMembers({});
    expect(result.data?.[0]?.rating_average).toBeNull();
    expect(result.data?.[0]?.items_shared).toBe(0);
    expect(result.data?.[0]?.items_received).toBe(0);
  });

  it("pins the || 0 quirks: zero scores and empty-string avatar", async () => {
    resolveWith({
      data: [
        memberRow({
          engagement_score: 0,
          churn_risk_score: 0,
          ltv_score: 0,
          total_interactions: 0,
          profiles: [{ first_name: "Jane", second_name: "Doe", email: "", avatar_url: "" }],
        }),
      ],
    });
    const result = await getSampleMembers({});
    expect(result.data?.[0]).toMatchObject({
      engagement_score: 0,
      churn_risk_score: 0,
      ltv_score: 0,
      total_interactions: 0,
      email: "",
      avatar_url: null,
    });
  });

  it("falls back to Unknown when both names are empty strings", async () => {
    resolveWith({
      data: [memberRow({ profiles: [{ first_name: "", second_name: "", email: null, avatar_url: null }] })],
    });
    const result = await getSampleMembers({});
    expect(result.data?.[0]?.full_name).toBe("Unknown");
  });

  it("defaults undefined numeric fields to 0 and passes last_interaction_at: null through", async () => {
    resolveWith({
      data: [
        memberRow({
          engagement_score: undefined,
          churn_risk_score: undefined,
          ltv_score: undefined,
          total_interactions: undefined,
          last_interaction_at: null,
        }),
      ],
    });
    const result = await getSampleMembers({});
    expect(result.data?.[0]).toMatchObject({
      engagement_score: 0,
      churn_risk_score: 0,
      ltv_score: 0,
      total_interactions: 0,
      last_interaction_at: null,
    });
    expect(result.error).toBeNull();
  });

  it("catches a non-array data payload (string) instead of throwing", async () => {
    resolveWith({ data: "not-an-array" });
    const result = await getSampleMembers({});
    expect(result.data).toBeNull();
    expect(result.error).toBeInstanceOf(TypeError);
    expect(loggerError).toHaveBeenCalledTimes(1);
    expect(loggerError).toHaveBeenCalledWith("Error fetching sample members", result.error);
  });

  it("catches a null row instead of throwing", async () => {
    resolveWith({ data: [null] });
    const result = await getSampleMembers({});
    expect(result.data).toBeNull();
    expect(result.error).toBeInstanceOf(TypeError);
    expect(loggerError).toHaveBeenCalledTimes(1);
  });
});

// =============================================================================
// buildSegmentQuery — edges (pinned current behavior, do not "fix")
// =============================================================================

describe("buildSegmentQuery — edge cases", () => {
  it("passes negative score bounds through verbatim", () => {
    expect(buildSegmentQuery({ engagement_score: { min: -5 } })).toContain("engagement_score >= -5");
  });

  it("passes out-of-range score bounds through verbatim", () => {
    expect(buildSegmentQuery({ churn_risk_score: { max: 101 } })).toContain("churn_risk_score <= 101");
  });

  it("emits a NaN bound verbatim", () => {
    expect(buildSegmentQuery({ ltv_score: { min: Number.NaN } })).toContain("ltv_score >= NaN");
  });

  it("passes an unknown tags_operator through verbatim", () => {
    expect(buildSegmentQuery(asFilters({ tags: ["t1"], tags_operator: "XOR" }))).toContain(
      "/* Tag filter (XOR): t1 (requires JOIN with crm_customer_tag_assignments) */",
    );
  });

  it("passes a quote inside custom_sql through verbatim inside the comment", () => {
    expect(buildSegmentQuery({ custom_sql: "AND name = 'O''Brien'" })).toContain(
      "/* Custom SQL: AND name = 'O''Brien' */",
    );
  });

  it("does not escape a quote in customer_type (pins unescaped interpolation)", () => {
    expect(buildSegmentQuery(asFilters({ customer_type: "donor' OR '1'='1" }))).toContain(
      "customer_type = 'donor' OR '1'='1'",
    );
  });

  it("emits no condition for empty range objects", () => {
    expect(buildSegmentQuery({ engagement_score: {}, last_interaction: {} })).toBe(
      "SELECT * FROM crm_customers WHERE is_archived = false",
    );
    expect(buildSegmentQuery({ items_shared: {}, reputation_score: {} })).toBe(
      "SELECT * FROM crm_customers WHERE is_archived = false",
    );
  });

  it("emits no tag comment for an empty tags array even with an operator set", () => {
    const query = buildSegmentQuery({ tags: [], tags_operator: "AND" });
    expect(query).toBe("SELECT * FROM crm_customers WHERE is_archived = false");
    expect(query).not.toContain("Tag filter");
  });

  it("omits empty-string customer_type, lifecycle_stage, and created bounds", () => {
    expect(
      buildSegmentQuery(asFilters({ customer_type: "", lifecycle_stage: "", created_after: "", created_before: "" })),
    ).toBe("SELECT * FROM crm_customers WHERE is_archived = false");
  });

  it("emits a 0-day last_interaction bound (0 is not undefined)", () => {
    expect(buildSegmentQuery({ last_interaction: { days_ago_min: 0 } })).toContain(
      "last_interaction_at <= NOW() - INTERVAL '0 days'",
    );
  });

  it("omits empty trust_level and empty custom_sql", () => {
    expect(buildSegmentQuery({ trust_level: [], custom_sql: "" })).toBe(
      "SELECT * FROM crm_customers WHERE is_archived = false",
    );
  });

  it("passes a negative days_ago bound through verbatim", () => {
    expect(buildSegmentQuery({ last_interaction: { days_ago_max: -3 } })).toContain(
      "last_interaction_at >= NOW() - INTERVAL '-3 days'",
    );
  });
});

// =============================================================================
// validateSegmentFilters — edges
// =============================================================================

describe("validateSegmentFilters — invalid enums", () => {
  it("reports the exact message for an invalid customer_type", () => {
    expect(validateSegmentFilters(asFilters({ customer_type: "wizard" }))).toEqual({
      valid: false,
      errors: ["Invalid customer_type: wizard. Must be one of: donor, receiver, both, all"],
    });
  });

  it("reports the exact message for an invalid lifecycle_stage", () => {
    expect(validateSegmentFilters(asFilters({ lifecycle_stage: "sleeping" }))).toEqual({
      valid: false,
      errors: ["Invalid lifecycle_stage: sleeping. Must be one of: lead, active, champion, at_risk, churned, all"],
    });
  });

  it("reports the exact message for an invalid tags_operator", () => {
    expect(validateSegmentFilters(asFilters({ tags_operator: "XOR" }))).toEqual({
      valid: false,
      errors: ["Invalid tags_operator: XOR. Must be one of: AND, OR"],
    });
  });

  it("is case-sensitive: 'Donor' and 'and' are invalid", () => {
    const result = validateSegmentFilters(asFilters({ customer_type: "Donor", tags_operator: "and" }));
    expect(result.valid).toBe(false);
    expect(result.errors).toContain("Invalid customer_type: Donor. Must be one of: donor, receiver, both, all");
    expect(result.errors).toContain("Invalid tags_operator: and. Must be one of: AND, OR");
  });

  it("ignores empty-string enums (falsy guard, no error)", () => {
    expect(validateSegmentFilters(asFilters({ customer_type: "", lifecycle_stage: "", tags_operator: "" }))).toEqual({
      valid: true,
      errors: [],
    });
  });
});

describe("validateSegmentFilters — score ranges", () => {
  const scoreFields = ["engagement_score", "churn_risk_score", "ltv_score"] as const;

  it.each(scoreFields)("%s.min below 0 is an error with the exact message", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { min: -1 } }))).toEqual({
      valid: false,
      errors: [`${field}.min must be between 0 and 100`],
    });
  });

  it.each(scoreFields)("%s.min above 100 is an error", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { min: 101 } })).errors).toEqual([
      `${field}.min must be between 0 and 100`,
    ]);
  });

  it.each(scoreFields)("%s.max below 0 is an error", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { max: -1 } })).errors).toEqual([
      `${field}.max must be between 0 and 100`,
    ]);
  });

  it.each(scoreFields)("%s.max above 100 is an error", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { max: 101 } })).errors).toEqual([
      `${field}.max must be between 0 and 100`,
    ]);
  });

  it.each(scoreFields)("%s.min greater than max is an error", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { min: 80, max: 20 } }))).toEqual({
      valid: false,
      errors: [`${field}.min cannot be greater than ${field}.max`],
    });
  });

  it("collects both out-of-range errors for a single score range", () => {
    expect(validateSegmentFilters({ engagement_score: { min: -1, max: 101 } })).toEqual({
      valid: false,
      errors: ["engagement_score.min must be between 0 and 100", "engagement_score.max must be between 0 and 100"],
    });
  });

  it("pins the NaN gap: NaN bounds pass every comparison and are accepted", () => {
    expect(validateSegmentFilters({ engagement_score: { min: Number.NaN, max: Number.NaN } })).toEqual({
      valid: true,
      errors: [],
    });
  });
});

describe("validateSegmentFilters — items ranges", () => {
  it.each(["items_shared", "items_received"] as const)("%s.min below 0 is an error", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { min: -1 } }))).toEqual({
      valid: false,
      errors: [`${field}.min must be >= 0`],
    });
  });

  it.each(["items_shared", "items_received"] as const)("%s.max below 0 is an error", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { max: -1 } }))).toEqual({
      valid: false,
      errors: [`${field}.max must be >= 0`],
    });
  });

  it.each(["items_shared", "items_received"] as const)("%s.min greater than max is an error", (field) => {
    expect(validateSegmentFilters(asFilters({ [field]: { min: 5, max: 2 } }))).toEqual({
      valid: false,
      errors: [`${field}.min cannot be greater than ${field}.max`],
    });
  });
});

describe("validateSegmentFilters — last_interaction", () => {
  it("rejects a negative days_ago_min", () => {
    expect(validateSegmentFilters({ last_interaction: { days_ago_min: -1 } })).toEqual({
      valid: false,
      errors: ["last_interaction.days_ago_min must be >= 0"],
    });
  });

  it("rejects a negative days_ago_max", () => {
    expect(validateSegmentFilters({ last_interaction: { days_ago_max: -1 } })).toEqual({
      valid: false,
      errors: ["last_interaction.days_ago_max must be >= 0"],
    });
  });

  it("rejects days_ago_min < days_ago_max (more recent is the smaller number)", () => {
    expect(validateSegmentFilters({ last_interaction: { days_ago_min: 5, days_ago_max: 30 } })).toEqual({
      valid: false,
      errors: ["last_interaction.days_ago_min should be >= days_ago_max (more recent is smaller number)"],
    });
  });

  it("accepts days_ago_min 0", () => {
    expect(validateSegmentFilters({ last_interaction: { days_ago_min: 0 } })).toEqual({ valid: true, errors: [] });
  });
});

describe("validateSegmentFilters — date ranges", () => {
  it("rejects created_after later than created_before", () => {
    expect(validateSegmentFilters({ created_after: "2026-06-30", created_before: "2026-01-01" })).toEqual({
      valid: false,
      errors: ["created_after cannot be later than created_before"],
    });
  });

  it("pins the NaN gap: an invalid created_after date is accepted", () => {
    expect(validateSegmentFilters({ created_after: "not-a-date", created_before: "2026-01-01" })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("pins the NaN gap: both invalid dates are accepted", () => {
    expect(validateSegmentFilters({ created_after: "nope", created_before: "also-nope" })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("checks the range only when both bounds are present", () => {
    expect(validateSegmentFilters({ created_after: "2026-06-30" })).toEqual({ valid: true, errors: [] });
    expect(validateSegmentFilters({ created_before: "2026-01-01" })).toEqual({ valid: true, errors: [] });
  });
});

describe("validateSegmentFilters — validation gaps (pinned, not fixed)", () => {
  it("does not flag an out-of-range reputation_score", () => {
    expect(validateSegmentFilters({ reputation_score: { min: 999, max: -5 } })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("does not flag arbitrary trust_level values", () => {
    expect(validateSegmentFilters({ trust_level: [999, -1, 0] })).toEqual({ valid: true, errors: [] });
  });

  it("does not flag arbitrary custom_sql", () => {
    expect(validateSegmentFilters({ custom_sql: "DROP TABLE crm_customers; --" })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("does not flag tag content or an empty range object", () => {
    expect(validateSegmentFilters({ tags: ["anything"], engagement_score: {} })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it("accumulates errors across unrelated categories instead of failing on the first", () => {
    const result = validateSegmentFilters(
      asFilters({
        customer_type: "wizard",
        items_shared: { min: -1 },
        last_interaction: { days_ago_min: 1, days_ago_max: 9 },
        created_after: "2026-06-30",
        created_before: "2026-01-01",
      }),
    );
    expect(result.valid).toBe(false);
    expect(result.errors).toEqual([
      "Invalid customer_type: wizard. Must be one of: donor, receiver, both, all",
      "items_shared.min must be >= 0",
      "last_interaction.days_ago_min should be >= days_ago_max (more recent is smaller number)",
      "created_after cannot be later than created_before",
    ]);
  });
});
