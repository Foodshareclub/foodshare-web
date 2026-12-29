/**
 * Analytics-AI Server Actions — envelope contract tests
 *
 * Covers the action envelope for src/app/actions/analytics-ai.ts:
 *  - auth: all three actions reject unauthenticated + non-admin callers
 *    ("Unauthorized" / "Admin access required", UNAUTHORIZED) with MotherDuck
 *    never touched on a gate failure
 *  - schema: success envelopes (ServerActionResult {success,data} /
 *    {success,error:{message,code}}); the SQL validation gate (SELECT-only,
 *    no stacked statements, keyword blocklist) -> VALIDATION_ERROR
 *  - error paths: askAnalyticsQuestion / generateWeeklyReport -> error envelope
 *    (UNKNOWN_ERROR); getAIInsights FAILS OPEN (serverActionSuccess([]) on
 *    error) and falls back to default insights on malformed LLM JSON
 *
 * Mirrors the admin-insights.test.ts mock pattern. MotherDuck is mocked at the
 * global fetch boundary with real Response objects; @/lib/errors is left real
 * so the envelope shape is pinned, not re-invented.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

const mockState = {
  user: null as { id: string } | null,
  isAdmin: false,
  token: "md-token" as string | null,
  fetchQueue: [] as Array<{ status?: number; body?: unknown; throw?: Error }>,
  fetchCalls: [] as Array<{ url: string; opts: RequestInit }>,
};

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => ({
    auth: { getUser: mock(async () => ({ data: { user: mockState.user }, error: null })) },
  })),
  createCachedClient: mock(async () => ({})),
  createServerClient: mock(async () => ({})),
}));

mock.module("@/lib/data/admin-check", () => ({
  checkUserIsAdmin: mock(async () => ({
    isAdmin: mockState.isAdmin,
    isSuperAdmin: mockState.isAdmin,
    roles: mockState.isAdmin ? ["admin"] : [],
    userId: mockState.user?.id ?? null,
  })),
}));

mock.module("@/lib/email/vault", () => ({
  getMotherDuckToken: mock(async () => mockState.token),
}));

import { askAnalyticsQuestion, generateWeeklyReport, getAIInsights } from "@/app/actions/analytics-ai";

const realFetch = globalThis.fetch;

/** A MotherDuck sql-generation response: data[0].result.sql = the generated SQL. */
const sqlGen = (sql: string) => ({ body: { data: [{ result: { sql } }] } });

beforeEach(() => {
  mockState.user = null;
  mockState.isAdmin = false;
  mockState.token = "md-token";
  mockState.fetchQueue = [];
  mockState.fetchCalls = [];
  globalThis.fetch = (async (url: RequestInfo | URL, opts?: RequestInit) => {
    mockState.fetchCalls.push({ url: String(url), opts: opts ?? {} });
    const next = mockState.fetchQueue.shift();
    if (!next) throw new Error("unexpected MotherDuck fetch call");
    if (next.throw) throw next.throw;
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
  }) as typeof globalThis.fetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

const authedAdmin = () => {
  mockState.user = { id: "admin-1" };
  mockState.isAdmin = true;
};

describe("analytics-ai auth gates", () => {
  it("askAnalyticsQuestion rejects an unauthenticated caller", async () => {
    const r = await askAnalyticsQuestion("how many users?");
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Unauthorized");
    expect(r.error.code).toBe("UNAUTHORIZED");
    expect(mockState.fetchCalls.length).toBe(0);
  });

  it("askAnalyticsQuestion rejects a non-admin caller", async () => {
    mockState.user = { id: "user-1" };
    const r = await askAnalyticsQuestion("how many users?");
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Admin access required");
    expect(r.error.code).toBe("UNAUTHORIZED");
    expect(mockState.fetchCalls.length).toBe(0);
  });

  it("generateWeeklyReport rejects an unauthenticated caller", async () => {
    const r = await generateWeeklyReport();
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Unauthorized");
    expect(r.error.code).toBe("UNAUTHORIZED");
    expect(mockState.fetchCalls.length).toBe(0);
  });

  it("generateWeeklyReport rejects a non-admin caller", async () => {
    mockState.user = { id: "user-1" };
    const r = await generateWeeklyReport();
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Admin access required");
    expect(mockState.fetchCalls.length).toBe(0);
  });

  it("getAIInsights rejects an unauthenticated caller", async () => {
    const r = await getAIInsights();
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Unauthorized");
    expect(r.error.code).toBe("UNAUTHORIZED");
    expect(mockState.fetchCalls.length).toBe(0);
  });

  it("getAIInsights rejects a non-admin caller", async () => {
    mockState.user = { id: "user-1" };
    const r = await getAIInsights();
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Admin access required");
    expect(mockState.fetchCalls.length).toBe(0);
  });
});

describe("analytics-ai success envelopes", () => {
  it("askAnalyticsQuestion returns the NLQueryResult envelope with LIMIT injected", async () => {
    authedAdmin();
    mockState.fetchQueue = [
      sqlGen("SELECT count(*) FROM full_users"),
      { body: { data: [{ count: 42 }] } },
      { body: { data: [{ result: { answer: "There are 42 users." } }] } },
    ];
    const r = await askAnalyticsQuestion("how many users?");
    if (!r.success) throw new Error(`expected success envelope: ${JSON.stringify(r.error)}`);
    expect(r.data.question).toBe("how many users?");
    expect(r.data.generatedSQL).toBe("SELECT count(*) FROM full_users LIMIT 1000");
    expect(r.data.answer).toBe("There are 42 users.");
    expect(r.data.data).toEqual([{ count: 42 }]);
    expect(typeof r.data.executionTimeMs).toBe("number");
    expect(mockState.fetchCalls.length).toBe(3);
  });

  it("askAnalyticsQuestion does not double-append an existing LIMIT", async () => {
    authedAdmin();
    mockState.fetchQueue = [
      sqlGen("SELECT * FROM full_listings LIMIT 10"),
      { body: { data: [] } },
      { body: { data: [{ result: { answer: "10 listings." } }] } },
    ];
    const r = await askAnalyticsQuestion("recent listings?");
    if (!r.success) throw new Error(`expected success envelope: ${JSON.stringify(r.error)}`);
    expect(r.data.generatedSQL).toBe("SELECT * FROM full_listings LIMIT 10");
  });

  it("generateWeeklyReport returns the WeeklyReport envelope", async () => {
    authedAdmin();
    mockState.fetchQueue = [
      { body: { data: [{ new_users: 10, new_listings: 5, arranged_items: 3, top_category: "produce" }] } },
      {
        body: {
          data: [{ result: { summary: "Great week!", highlight1: "h1", highlight2: "h2", highlight3: "h3" } }],
        },
      },
    ];
    const r = await generateWeeklyReport();
    if (!r.success) throw new Error(`expected success envelope: ${JSON.stringify(r.error)}`);
    expect(r.data.summary).toBe("Great week!");
    expect(r.data.highlights).toEqual(["h1", "h2", "h3"]);
    expect(r.data.metrics).toEqual({ newUsers: 10, newListings: 5, arrangedItems: 3, topCategory: "produce" });
    expect(typeof r.data.period).toBe("string");
    expect(typeof r.data.generatedAt).toBe("string");
    expect(mockState.fetchCalls.length).toBe(2);
  });

  it("getAIInsights returns the parsed insight array", async () => {
    authedAdmin();
    const insight = { type: "trend" as const, title: "t", description: "d", confidence: 0.9 };
    mockState.fetchQueue = [
      { body: { data: [{ daily: [], categories: [], engagement: {} }] } },
      { body: { data: [{ result: { insights: JSON.stringify([insight]) } }] } },
    ];
    const r = await getAIInsights();
    if (!r.success) throw new Error(`expected success envelope: ${JSON.stringify(r.error)}`);
    expect(Array.isArray(r.data)).toBe(true);
    expect(r.data[0]).toEqual(insight);
    expect(mockState.fetchCalls.length).toBe(2);
  });
});

describe("analytics-ai SQL validation gate (askAnalyticsQuestion)", () => {
  it("blocks a non-SELECT generated query", async () => {
    authedAdmin();
    mockState.fetchQueue = [sqlGen("DELETE FROM full_users")];
    const r = await askAnalyticsQuestion("delete users?");
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Only SELECT queries are allowed");
    expect(r.error.code).toBe("VALIDATION_ERROR");
    expect(mockState.fetchCalls.length).toBe(1); // only the sql-gen call
  });

  it("blocks stacked statements", async () => {
    authedAdmin();
    mockState.fetchQueue = [sqlGen("SELECT 1; DROP TABLE full_users")];
    const r = await askAnalyticsQuestion("drop?");
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Multiple statements are not allowed");
    expect(r.error.code).toBe("VALIDATION_ERROR");
    expect(mockState.fetchCalls.length).toBe(1);
  });

  it("blocks a disallowed SQL keyword", async () => {
    authedAdmin();
    mockState.fetchQueue = [sqlGen("SELECT * FROM full_users ATTACH 'evil'")];
    const r = await askAnalyticsQuestion("attach?");
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("Query contains disallowed SQL keywords");
    expect(r.error.code).toBe("VALIDATION_ERROR");
    expect(mockState.fetchCalls.length).toBe(1);
  });
});

describe("analytics-ai error paths", () => {
  it("askAnalyticsQuestion returns an error envelope when the token is missing", async () => {
    authedAdmin();
    mockState.token = null;
    const r = await askAnalyticsQuestion("how many users?");
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.message).toBe("MotherDuck token not configured");
    expect(r.error.code).toBe("UNKNOWN_ERROR");
    expect(mockState.fetchCalls.length).toBe(0); // token checked before fetch
  });

  it("askAnalyticsQuestion returns an error envelope on a MotherDuck HTTP failure", async () => {
    authedAdmin();
    mockState.fetchQueue = [{ status: 500, body: { error: "boom" } }];
    const r = await askAnalyticsQuestion("how many users?");
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.code).toBe("UNKNOWN_ERROR");
    expect(r.error.message).toContain("MotherDuck API error: 500");
    expect(mockState.fetchCalls.length).toBe(1);
  });

  it("generateWeeklyReport returns an error envelope when MotherDuck throws", async () => {
    authedAdmin();
    mockState.fetchQueue = [{ throw: new Error("network down") }];
    const r = await generateWeeklyReport();
    if (r.success) throw new Error("expected error envelope");
    expect(r.error.code).toBe("UNKNOWN_ERROR");
  });

  it("getAIInsights FAILS OPEN: returns success([]) when MotherDuck throws", async () => {
    authedAdmin();
    mockState.fetchQueue = [{ throw: new Error("network down") }];
    const r = await getAIInsights();
    if (!r.success) throw new Error("expected fail-open success envelope, not an error");
    expect(r.data).toEqual([]);
  });

  it("getAIInsights falls back to default insights on malformed LLM JSON", async () => {
    authedAdmin();
    mockState.fetchQueue = [
      { body: { data: [{ daily: [], categories: [], engagement: {} }] } },
      { body: { data: [{ result: { insights: "not-valid-json" } }] } },
    ];
    const r = await getAIInsights();
    if (!r.success) throw new Error(`expected success envelope: ${JSON.stringify(r.error)}`);
    expect(r.data.length).toBe(2);
    expect(r.data[0].title).toBe("Steady Growth");
    expect(r.data[1].title).toBe("Engage Inactive Users");
  });
});
