/**
 * Unit tests for getCohortRetentionState (t_58960314).
 *
 * The read path is the public RPC cohort_retention_drop_state on the
 * service-role client (metrics schema is not PostgREST-exposed). These tests
 * pin the contract the admin panel relies on:
 *   - requireAdmin gates before any transport (non-admin never reaches the RPC)
 *   - RPC failure surfaces as a DATABASE_ERROR result, never a silent zero
 *   - zero rows (fail-open: no evaluable week / stale table) is null, not an error
 *   - a returned row is parsed from PostgREST string numerics
 *   - a contract-violating row surfaces as an error instead of half-parsing
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";

const mockState = {
  isAdmin: true,
  rpcResult: { data: null as unknown, error: null as { message: string } | null },
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
};

mock.module("@/lib/data/admin-check", () => ({
  requireAdmin: mock(() => {
    if (!mockState.isAdmin) throw new Error("Admin access required");
    return Promise.resolve("admin-1");
  }),
  // analytics.ts also imports guardAdmin for the referral-funnel path.
  guardAdmin: mock(() =>
    mockState.isAdmin
      ? Promise.resolve({ ok: true, adminId: "admin-1" })
      : Promise.resolve({ ok: false, error: "Admin access required" }),
  ),
}));

mock.module("@/lib/supabase/admin", () => ({
  createAdminClient: mock(() => ({
    rpc: mock((fn: string, args: Record<string, unknown>) => {
      mockState.rpcCalls.push({ fn, args });
      return Promise.resolve(mockState.rpcResult);
    }),
  })),
}));

// The data layer also imports the cookie-aware client; it must not be used
// on this path (the RPC is service_role-only), so fail loudly if reached.
mock.module("@/lib/supabase/server", () => ({
  createClient: mock(() => {
    throw new Error("cohort retention read must use the service-role client");
  }),
  createCachedClient: mock(() => {
    throw new Error("cohort retention read must use the service-role client");
  }),
}));

const { getCohortRetentionState } = await import("@/lib/data/analytics");

const RPC_ROW = {
  cohort_week: "2026-12-14",
  signups: "42",
  first_claims: "17",
  first_claim_rate: "0.4048",
  baseline_rate: "0.5123",
  baseline_weeks: "4",
  min_cohort: "5",
};

describe("getCohortRetentionState", () => {
  beforeEach(() => {
    mockState.isAdmin = true;
    mockState.rpcResult = { data: null, error: null };
    mockState.rpcCalls = [];
  });

  it("gates on requireAdmin before any transport", async () => {
    mockState.isAdmin = false;
    await expect(getCohortRetentionState()).rejects.toThrow("Admin access required");
    expect(mockState.rpcCalls).toHaveLength(0);
  });

  it("calls cohort_retention_drop_state with the provisional min cohort", async () => {
    mockState.rpcResult = { data: [], error: null };
    await getCohortRetentionState();
    expect(mockState.rpcCalls).toHaveLength(1);
    expect(mockState.rpcCalls[0].fn).toBe("cohort_retention_drop_state");
    expect(mockState.rpcCalls[0].args).toEqual({ p_min_cohort: 5 });
  });

  it("surfaces RPC failure as DATABASE_ERROR", async () => {
    mockState.rpcResult = { data: null, error: { message: "permission denied" } };
    const result = await getCohortRetentionState();
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("DATABASE_ERROR");
    }
  });

  it("treats zero rows (fail-open) as null, not an error", async () => {
    mockState.rpcResult = { data: [], error: null };
    const result = await getCohortRetentionState();
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toBeNull();
    }
  });

  it("parses a returned row from PostgREST string numerics", async () => {
    mockState.rpcResult = { data: [RPC_ROW], error: null };
    const result = await getCohortRetentionState();
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        cohortWeek: "2026-12-14",
        signups: 42,
        firstClaims: 17,
        firstClaimRate: 0.4048,
        baselineRate: 0.5123,
        baselineWeeks: 4,
        minCohort: 5,
      });
    }
  });

  it("rejects a contract-violating row instead of half-parsing", async () => {
    mockState.rpcResult = { data: [{ signups: "42" }], error: null };
    const result = await getCohortRetentionState();
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("DATABASE_ERROR");
    }
  });
});
