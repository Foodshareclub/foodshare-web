/**
 * Analytics-Data Server Actions — envelope + auth/authz contract tests
 *
 * Pins the contract of src/app/actions/analytics-data.ts (the 12 fetch*
 * wrappers over src/lib/data/analytics.ts):
 *
 *  - envelope: every action answers with a ServerActionResult —
 *    {success:true, data} or {success:false, error:{message,code}}. @/lib/errors
 *    is left REAL so the envelope shape is pinned, not re-invented.
 *  - auth/authz boundary: an UNAUTHENTICATED caller never receives data. The
 *    surface uses three guard idioms, all pinned here:
 *      * session-only (9 actions): {success:false, error:{message:"Unauthorized",
 *        code:"UNAUTHORIZED"}} before any table query;
 *      * requireAdmin() (fetchAnalyticsSummary, fetchCohortRetentionState):
 *        the action REJECTS with "Not authenticated" / "Admin access required";
 *      * guardAdmin() (fetchReferralFunnel): {success:false, error:{...,
 *        code:"FORBIDDEN"}}.
 *    On every gate failure no data query (from/rpc) is issued.
 *  - error path: a table-query failure surfaces as a DATABASE_ERROR envelope.
 *
 * @/lib/data/admin-check is left REAL too, so the guard logic under test is the
 * shipped one; only the Supabase clients are mocked. The user_roles lookup is
 * table-aware: an admin session resolves roles ["admin"], a non-admin resolves [].
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

const mockState = {
  user: null as { id: string } | null,
  isAdmin: false,
  queryCalls: [] as string[],
  rpcCalls: [] as string[],
  queryResult: {
    data: [] as unknown[] | null,
    error: null as { message: string } | null,
    count: 0,
  },
  rpcResult: {
    data: [] as unknown[],
    error: null as { message: string } | null,
  },
};

/** Awaitable query builder; resolves to mockState.queryResult (user_roles is special-cased). */
function chainable(table: string) {
  const q: Record<string, unknown> = {
    select: () => q,
    insert: () => q,
    update: () => q,
    delete: () => q,
    upsert: () => q,
    eq: () => q,
    neq: () => q,
    gt: () => q,
    gte: () => q,
    lt: () => q,
    lte: () => q,
    like: () => q,
    ilike: () => q,
    is: () => q,
    in: () => q,
    not: () => q,
    or: () => q,
    filter: () => q,
    contains: () => q,
    order: () => q,
    range: () => q,
    limit: () => q,
    single: () => q,
    maybeSingle: () => q,
    then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) => {
      mockState.queryCalls.push(table);
      const result =
        table === "user_roles"
          ? {
              data: mockState.isAdmin ? [{ roles: { name: "admin" } }] : [],
              error: null,
            }
          : mockState.queryResult;
      Promise.resolve(result).then(resolve, reject);
    },
  };
  return q;
}

function rpcChainable(name: string) {
  const q: Record<string, unknown> = {
    then: (resolve: (v: unknown) => void, reject?: (e: unknown) => void) => {
      mockState.rpcCalls.push(name);
      Promise.resolve(mockState.rpcResult).then(resolve, reject);
    },
  };
  return q;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => ({
    auth: {
      getUser: mock(async () => ({
        data: { user: mockState.user },
        error: null,
      })),
    },
    from: (table: string) => chainable(table),
    rpc: (name: string) => rpcChainable(name),
  })),
  createCachedClient: mock(async () => ({})),
  createServerClient: mock(async () => ({})),
}));

mock.module("@/lib/supabase/admin", () => ({
  createAdminClient: mock(() => ({
    auth: {
      getUser: mock(async () => ({
        data: { user: mockState.user },
        error: null,
      })),
    },
    from: (table: string) => chainable(table),
    rpc: (name: string) => rpcChainable(name),
  })),
}));

import {
  fetchAnalyticsSummary,
  fetchCohortRetentionState,
  fetchConversionFunnel,
  fetchDailyActiveUsers,
  fetchGeographicHotspots,
  fetchInventoryAging,
  fetchListingTypeDistribution,
  fetchMonthlyGrowth,
  fetchReferralFunnel,
  fetchSyncStatus,
  fetchTopSharers,
  fetchUserRetentionCohorts,
} from "@/app/actions/analytics-data";

beforeEach(() => {
  mockState.user = null;
  mockState.isAdmin = false;
  mockState.queryCalls = [];
  mockState.rpcCalls = [];
  mockState.queryResult = { data: [], error: null, count: 0 };
  mockState.rpcResult = { data: [], error: null };
});

const noQueries = () => {
  expect(mockState.queryCalls).toEqual([]);
  expect(mockState.rpcCalls).toEqual([]);
};

/** No analytics-data query ran; the guard's own user_roles lookup may have. */
const noDataQueries = () => {
  expect(mockState.queryCalls.filter((t) => t !== "user_roles")).toEqual([]);
  expect(mockState.rpcCalls).toEqual([]);
};

const signIn = (isAdmin: boolean) => {
  mockState.user = { id: isAdmin ? "admin-1" : "user-1" };
  mockState.isAdmin = isAdmin;
};

// The 12 exported actions, grouped by guard idiom.
const SESSION_ONLY = [
  ["fetchMonthlyGrowth", fetchMonthlyGrowth],
  ["fetchDailyActiveUsers", fetchDailyActiveUsers],
  ["fetchConversionFunnel", fetchConversionFunnel],
  ["fetchUserRetentionCohorts", fetchUserRetentionCohorts],
  ["fetchInventoryAging", fetchInventoryAging],
  ["fetchListingTypeDistribution", fetchListingTypeDistribution],
  ["fetchTopSharers", fetchTopSharers],
  ["fetchSyncStatus", fetchSyncStatus],
  ["fetchGeographicHotspots", fetchGeographicHotspots],
] as const;

const REQUIRE_ADMIN = [
  ["fetchAnalyticsSummary", fetchAnalyticsSummary],
  ["fetchCohortRetentionState", fetchCohortRetentionState],
] as const;

describe("analytics-data auth boundary — unauthenticated", () => {
  for (const [name, fn] of SESSION_ONLY) {
    it(`${name} rejects an unauthenticated caller with an UNAUTHORIZED envelope`, async () => {
      const r = await fn();
      expect(r.success).toBe(false);
      if (r.success) throw new Error("unreachable");
      expect(r.error.message).toBe("Unauthorized");
      expect(r.error.code).toBe("UNAUTHORIZED");
      noQueries();
    });
  }

  for (const [name, fn] of REQUIRE_ADMIN) {
    it(`${name} rejects an unauthenticated caller (requireAdmin throws)`, async () => {
      await expect(fn()).rejects.toThrow("Not authenticated");
      noQueries();
    });
  }

  it("fetchReferralFunnel rejects an unauthenticated caller with a FORBIDDEN envelope", async () => {
    const r = await fetchReferralFunnel();
    expect(r.success).toBe(false);
    if (r.success) throw new Error("unreachable");
    expect(r.error.message).toBe("Not authenticated");
    expect(r.error.code).toBe("FORBIDDEN");
    noQueries();
  });
});

describe("analytics-data auth boundary — non-admin", () => {
  for (const [name, fn] of REQUIRE_ADMIN) {
    it(`${name} rejects a non-admin caller (requireAdmin throws)`, async () => {
      signIn(false);
      await expect(fn()).rejects.toThrow("Admin access required");
      noDataQueries();
    });
  }

  it("fetchReferralFunnel rejects a non-admin caller with a FORBIDDEN envelope", async () => {
    signIn(false);
    const r = await fetchReferralFunnel();
    expect(r.success).toBe(false);
    if (r.success) throw new Error("unreachable");
    expect(r.error.message).toBe("Admin access required");
    expect(r.error.code).toBe("FORBIDDEN");
    noDataQueries();
  });
});

describe("analytics-data envelope — success shape", () => {
  beforeEach(() => signIn(true));

  it("fetchAnalyticsSummary answers with the zeroed AnalyticsSummary envelope", async () => {
    const r = await fetchAnalyticsSummary();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(Object.keys(r.data).sort()).toEqual(
      [
        "activeUsers",
        "activeUsers7d",
        "activeUsersChange",
        "arrangedChange",
        "arrangedListings",
        "foodSavedKg",
        "listingsChange",
        "newListingsThisMonth",
        "newUsersThisMonth",
        "totalConversations",
        "totalLikes",
        "totalListings",
        "totalUsers",
        "totalViews",
        "usersChange",
        "usersWithPosts",
        "activeListings",
      ].sort(),
    );
    expect(r.data.totalUsers).toBe(0);
  });

  it("fetchMonthlyGrowth answers with 12 month buckets", async () => {
    const r = await fetchMonthlyGrowth();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toHaveLength(12);
    expect(new Set(r.data.map((m) => m.month)).size).toBe(12);
    expect(Object.keys(r.data[0]).sort()).toEqual(["listings", "month", "users"]);
  });

  it("fetchDailyActiveUsers answers with an empty array envelope", async () => {
    const r = await fetchDailyActiveUsers();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toEqual([]);
  });

  it("fetchConversionFunnel answers with the three funnel steps", async () => {
    const r = await fetchConversionFunnel();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data.map((s) => s.step)).toEqual(["Listings", "Requests", "Arranged"]);
    expect(Object.keys(r.data[0]).sort()).toEqual(["count", "dropoff", "step"]);
  });

  it("fetchUserRetentionCohorts answers with an empty array envelope", async () => {
    const r = await fetchUserRetentionCohorts();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toEqual([]);
  });

  it("fetchInventoryAging answers with the three aging buckets", async () => {
    const r = await fetchInventoryAging();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data.map((b) => b.bucket)).toEqual(["0-7 days", "7-30 days", "30+ days"]);
  });

  it("fetchListingTypeDistribution answers with an empty array envelope", async () => {
    const r = await fetchListingTypeDistribution();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toEqual([]);
  });

  it("fetchTopSharers answers with an empty array envelope", async () => {
    const r = await fetchTopSharers();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toEqual([]);
  });

  it("fetchSyncStatus answers with the three table rows", async () => {
    const r = await fetchSyncStatus();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data.map((s) => s.tableName)).toEqual(["profiles", "posts", "rooms"]);
    expect(Object.keys(r.data[0]).sort()).toEqual(["lastSyncAt", "recordsSynced", "syncMode", "tableName"]);
  });

  it("fetchGeographicHotspots answers with an empty array envelope", async () => {
    const r = await fetchGeographicHotspots();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toEqual([]);
  });

  it("fetchReferralFunnel answers with the zeroed ReferralFunnel envelope", async () => {
    const r = await fetchReferralFunnel();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(Object.keys(r.data).sort()).toEqual(["channels", "codes", "totals", "weeks", "windowDays"]);
    expect(r.data.windowDays).toBe(90);
    expect(r.data.totals).toEqual({
      shares: 0,
      landings: 0,
      signups: 0,
      codesMinted: 0,
    });
  });

  it("fetchCohortRetentionState answers with a null-data envelope on an empty RPC", async () => {
    const r = await fetchCohortRetentionState();
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toBeNull();
  });
});

describe("analytics-data envelope — error path", () => {
  it("fetchAnalyticsSummary surfaces a table-query failure as DATABASE_ERROR", async () => {
    signIn(true);
    mockState.queryResult = {
      data: null,
      error: { message: "boom" },
      count: 0,
    };
    const r = await fetchAnalyticsSummary();
    expect(r.success).toBe(false);
    if (r.success) throw new Error("unreachable");
    expect(r.error.code).toBe("DATABASE_ERROR");
    expect(r.error.message).toBe("Analytics unavailable: total users failed to load");
  });
});

describe("analytics-data request params", () => {
  it("fetchTopSharers honours the limit argument", async () => {
    signIn(true);
    // Two arranged users; limit 1 must slice to a single row.
    mockState.queryResult = {
      data: [
        { profile_id: "a", is_arranged: true, profiles: { nickname: "A" } },
        { profile_id: "a", is_arranged: true, profiles: { nickname: "A" } },
        { profile_id: "b", is_arranged: true, profiles: { nickname: "B" } },
        { profile_id: "b", is_arranged: true, profiles: { nickname: "B" } },
      ],
      error: null,
      count: 0,
    };
    const r = await fetchTopSharers(1);
    expect(r.success).toBe(true);
    if (!r.success) throw new Error("unreachable");
    expect(r.data).toHaveLength(1);
  });
});
