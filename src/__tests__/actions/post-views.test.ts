/**
 * Contract tests for the post-views action envelope (src/app/actions/post-views.ts).
 *
 * The coverage-gap analysis (25/36 actions test-referenced) flagged this module.
 * Its actual contract, pinned here:
 *
 *  - envelope: every action resolves to an ActionResult — exactly two keys,
 *    { success: true, data } or { success: false, error: { code, message } }
 *    (failures carry details: undefined, which toEqual ignores).
 *  - auth: there is NO in-action auth gate — views are anonymous by design.
 *    supabase.auth.getUser() is consulted once per increment/detailed call for
 *    the activity-log user_id (null when signed out). A rejected getUser maps
 *    through withErrorHandling: a message containing "JWT" becomes UNAUTHORIZED
 *    ("Authentication required"); any other rejection becomes INTERNAL_ERROR
 *    with that message. A createClient/cookie failure also becomes
 *    INTERNAL_ERROR — the envelope is always produced, never a rejection.
 *  - schema: incrementPostView validates { postId: int>0, referrer?: string,
 *    source?: direct|search|social|internal } with zod safeParse; any failure
 *    resolves to VALIDATION_ERROR "Invalid post ID" and touches nothing
 *    downstream (no client, no RPC, no table read, no activity log, no
 *    invalidation). getPostViewCount rejects only falsy/<=0 postId (a
 *    non-integer like 1.5 passes — the manual guard has no int check).
 *    getBatchViewCounts rejects empty or >100-id arrays with VALIDATION_ERROR
 *    "Invalid post IDs (max 100)"; a non-array input throws BEFORE the
 *    envelope exists (validation sits outside withErrorHandling) so the call
 *    rejects. recordDetailedView has no input validation at all.
 *  - dedup: incrementPostView keys on `${sessionId}-${postId}` with a 30s
 *    cooldown; a deduplicated view still reads the current count from the posts
 *    table, skips RPC/activity/invalidation, and returns
 *    { views: current, recorded: false }. Session identity: cookie session_id,
 *    else the first segment of x-forwarded-for (no trim), else "anonymous".
 *  - increment path: posts(post_views) is read on every validated call; the RPC
 *    increment_post_view({ p_post_id }) is the sole writer and its result is
 *    Number()-coerced; a null RPC return (missing row) means recorded: false
 *    AFTER the activity log + invalidation have fired; an RPC error degrades to
 *    { views: current, recorded: false } with NO activity log/invalidation; the
 *    activity log is fire-and-forget (its rejection cannot affect the envelope);
 *    CACHE_TAGS.PRODUCT(id) is invalidated on the recorded path only.
 *  - read paths: getPostViewCount returns { views: post_views || 0 } (missing
 *    row -> 0); getBatchViewCounts maps rows to { id: post_views || 0 }
 *    (null -> 0); a query error throws into withErrorHandling -> INTERNAL_ERROR
 *    with the query message.
 *  - recordDetailedView awaits logPostView with
 *    { user_id, referrer, source: source || "direct", duration_ms, scroll_depth,
 *    user_agent } and resolves { success: true, data: undefined }; a
 *    logPostView rejection becomes INTERNAL_ERROR with its message (it is
 *    awaited here, unlike the increment path).
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

interface FakeResult {
  data: unknown;
  error: { message: string } | null;
}

interface TableQueryRecord {
  table: string;
  select: string;
  eq: Array<[string, unknown]>;
  in: Array<[string, unknown[]]>;
}

interface LogPostViewCall {
  postId: number;
  metadata: Record<string, unknown> | undefined;
}

const state = {
  createClientCalls: 0,
  createClientThrows: null as Error | null,
  getUserResult: { data: { user: null as { id: string } | null }, error: null },
  getUserThrows: null as Error | null,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  rpcResult: { data: null, error: null } as FakeResult,
  rpcThrows: null as { value: unknown } | null,
  tableQueries: [] as TableQueryRecord[],
  singleResult: { data: null, error: null } as FakeResult,
  inResult: { data: null, error: null } as FakeResult,
  logPostViewCalls: [] as LogPostViewCall[],
  logPostViewResult: { success: true, data: { id: "activity-1" } },
  logPostViewThrows: null as Error | null,
  invalidateTagCalls: [] as string[],
  headersMap: new Map<string, string>(),
  cookiesMap: new Map<string, string>(),
};

mock.module("@/lib/supabase/server", () => ({
  createClient: async () => {
    state.createClientCalls += 1;
    if (state.createClientThrows) {
      throw state.createClientThrows;
    }
    return {
      auth: {
        getUser: () => {
          if (state.getUserThrows) {
            return Promise.reject(state.getUserThrows);
          }
          return Promise.resolve(state.getUserResult);
        },
      },
      rpc: (fn: string, args: Record<string, unknown>) => {
        state.rpcCalls.push({ fn, args });
        if (state.rpcThrows) {
          return Promise.reject(state.rpcThrows.value);
        }
        return Promise.resolve(state.rpcResult);
      },
      from: (table: string) => {
        const record: TableQueryRecord = { table, select: "", eq: [], in: [] };
        state.tableQueries.push(record);
        const builder = {
          select: (cols: string) => {
            record.select = cols;
            return builder;
          },
          eq: (col: string, val: unknown) => {
            record.eq.push([col, val]);
            return builder;
          },
          in: (col: string, vals: unknown[]) => {
            record.in.push([col, vals]);
            return builder;
          },
          single: () => Promise.resolve(state.singleResult),
          then: (resolve: (v: FakeResult) => void, reject: (e: unknown) => void) => {
            Promise.resolve(state.inResult).then(resolve, reject);
          },
        };
        return builder;
      },
    };
  },
}));

mock.module("next/headers", () => ({
  headers: async () => ({
    get: (name: string) => state.headersMap.get(name) ?? null,
  }),
  cookies: async () => ({
    get: (name: string) => {
      const value = state.cookiesMap.get(name);
      return value === undefined ? undefined : { name, value };
    },
  }),
}));

mock.module("@/app/actions/post-activity", () => ({
  logPostView: (postId: number, metadata?: Record<string, unknown>) => {
    state.logPostViewCalls.push({ postId, metadata });
    if (state.logPostViewThrows) {
      return Promise.reject(state.logPostViewThrows);
    }
    return Promise.resolve(state.logPostViewResult);
  },
}));

mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: (tag: string) => {
    state.invalidateTagCalls.push(tag);
  },
}));

// The module registers a 60s cleanup interval at import time; stub it so the
// test process does not inherit a live timer, and restore it immediately.
const realSetInterval = globalThis.setInterval;
globalThis.setInterval = (() => 0) as unknown as typeof globalThis.setInterval;
const { incrementPostView, getPostViewCount, getBatchViewCounts, recordDetailedView } =
  await import("@/app/actions/post-views");
globalThis.setInterval = realSetInterval;

type IncrementResult = Awaited<ReturnType<typeof incrementPostView>>;
type CountResult = Awaited<ReturnType<typeof getPostViewCount>>;
type BatchResult = Awaited<ReturnType<typeof getBatchViewCounts>>;
type DetailedResult = Awaited<ReturnType<typeof recordDetailedView>>;

function expectValidationFailure(
  result: IncrementResult | CountResult | BatchResult,
  message = "Invalid post ID",
): void {
  expect(result.success).toBe(false);
  if (result.success) {
    throw new Error("unreachable: success result in failure assertion");
  }
  expect(result.error).toEqual({ code: "VALIDATION_ERROR", message });
}

function expectNoDownstream(): void {
  expect(state.createClientCalls).toBe(0);
  expect(state.rpcCalls).toHaveLength(0);
  expect(state.tableQueries).toHaveLength(0);
  expect(state.logPostViewCalls).toHaveLength(0);
  expect(state.invalidateTagCalls).toHaveLength(0);
}

beforeEach(() => {
  state.createClientCalls = 0;
  state.createClientThrows = null;
  state.getUserResult = { data: { user: null }, error: null };
  state.getUserThrows = null;
  state.rpcCalls = [];
  state.rpcResult = { data: null, error: null };
  state.rpcThrows = null;
  state.tableQueries = [];
  state.singleResult = { data: null, error: null };
  state.inResult = { data: null, error: null };
  state.logPostViewCalls = [];
  state.logPostViewResult = { success: true, data: { id: "activity-1" } };
  state.logPostViewThrows = null;
  state.invalidateTagCalls = [];
  state.headersMap = new Map();
  state.cookiesMap = new Map();
});

describe("post-views — incrementPostView envelope (exact ActionResult shape, RPC write path)", () => {
  it("resolves to exactly the keys success and data, with the RPC as the sole writer", async () => {
    state.rpcResult = { data: 42, error: null };
    state.singleResult = { data: { post_views: 41 }, error: null };
    const result = await incrementPostView(101);
    expect(Object.keys(result)).toEqual(["success", "data"]);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable: failure result in success assertion");
    }
    expect(result.data).toEqual({ views: 42, recorded: true });
    expect(state.rpcCalls).toEqual([{ fn: "increment_post_view", args: { p_post_id: 101 } }]);
    expect(state.tableQueries).toHaveLength(1);
    expect(state.tableQueries[0].table).toBe("posts");
    expect(state.tableQueries[0].select).toBe("post_views");
    expect(state.tableQueries[0].eq).toEqual([["id", 101]]);
    expect(state.invalidateTagCalls).toEqual(["product-101"]);
    expect(state.logPostViewCalls).toHaveLength(1);
    expect(state.logPostViewCalls[0].postId).toBe(101);
    expect(state.logPostViewCalls[0].metadata).toStrictEqual({
      user_id: null,
      session_id: "anonymous",
      referrer: undefined,
      source: "direct",
    });
  });

  it("Number()-coerces the RPC return value", async () => {
    state.rpcResult = { data: "42", error: null };
    state.singleResult = { data: { post_views: 41 }, error: null };
    const result = await incrementPostView(102);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({ views: 42, recorded: true });
  });

  it("passes referrer and source through to the activity log", async () => {
    state.rpcResult = { data: 1, error: null };
    state.singleResult = { data: { post_views: 0 }, error: null };
    const result = await incrementPostView(103, {
      referrer: "https://example.org/feed",
      source: "social",
    });
    expect(result.success).toBe(true);
    expect(state.logPostViewCalls[0].metadata).toStrictEqual({
      user_id: null,
      session_id: "anonymous",
      referrer: "https://example.org/feed",
      source: "social",
    });
  });
});

describe("post-views — incrementPostView schema (malformed input -> VALIDATION_ERROR, nothing downstream)", () => {
  it("rejects postId 0 and touches no downstream layer", async () => {
    const result = await incrementPostView(0);
    expect(Object.keys(result)).toEqual(["success", "error"]);
    expectValidationFailure(result);
    expectNoDownstream();
  });

  it("rejects a negative postId", async () => {
    expectValidationFailure(await incrementPostView(-3));
    expectNoDownstream();
  });

  it("rejects a non-integer postId", async () => {
    expectValidationFailure(await incrementPostView(1.5));
    expectNoDownstream();
  });

  it("rejects a string postId (zod number, not coercion)", async () => {
    expectValidationFailure(await incrementPostView("7" as unknown as number));
    expectNoDownstream();
  });

  it("rejects an unknown source enum value", async () => {
    expectValidationFailure(await incrementPostView(108, { source: "email" as unknown as "direct" }));
    expectNoDownstream();
  });
});

describe("post-views — incrementPostView dedup (session-keyed 30s cooldown)", () => {
  it("returns the current count unrecorded on the second call, skipping RPC/activity/invalidation", async () => {
    state.rpcResult = { data: 5, error: null };
    state.singleResult = { data: { post_views: 5 }, error: null };
    const first = await incrementPostView(9101);
    expect(first.success).toBe(true);
    if (!first.success) {
      throw new Error("unreachable");
    }
    expect(first.data).toEqual({ views: 5, recorded: true });

    const second = await incrementPostView(9101);
    expect(second.success).toBe(true);
    if (!second.success) {
      throw new Error("unreachable");
    }
    expect(second.data).toEqual({ views: 5, recorded: false });
    // The current count is read on BOTH calls; only the write path is skipped.
    expect(state.tableQueries).toHaveLength(2);
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.logPostViewCalls).toHaveLength(1);
    expect(state.invalidateTagCalls).toHaveLength(1);
  });

  it("derives the session from the cookie, else the first x-forwarded-for segment", async () => {
    state.rpcResult = { data: 1, error: null };
    state.singleResult = { data: { post_views: 0 }, error: null };

    state.cookiesMap.set("session_id", "sess-abc");
    await incrementPostView(9201);
    expect(state.logPostViewCalls[0].metadata).toStrictEqual({
      user_id: null,
      session_id: "sess-abc",
      referrer: undefined,
      source: "direct",
    });

    state.cookiesMap = new Map();
    state.headersMap.set("x-forwarded-for", "9.9.9.9, 7.7.7.7");
    await incrementPostView(9202);
    expect(state.logPostViewCalls[1].metadata).toStrictEqual({
      user_id: null,
      session_id: "9.9.9.9",
      referrer: undefined,
      source: "direct",
    });
  });
});

describe("post-views — incrementPostView error paths (auth + downstream failures -> envelopes)", () => {
  it("degrades an RPC error to the current count unrecorded, with no activity log or invalidation", async () => {
    state.rpcResult = { data: null, error: { message: "increment_post_view failed" } };
    state.singleResult = { data: { post_views: 9 }, error: null };
    const result = await incrementPostView(201);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({ views: 9, recorded: false });
    expect(state.logPostViewCalls).toHaveLength(0);
    expect(state.invalidateTagCalls).toHaveLength(0);
  });

  it("treats a null RPC return (missing row) as unrecorded AFTER logging and invalidating", async () => {
    state.rpcResult = { data: null, error: null };
    state.singleResult = { data: { post_views: 3 }, error: null };
    const result = await incrementPostView(202);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({ views: 3, recorded: false });
    expect(state.logPostViewCalls).toHaveLength(1);
    expect(state.invalidateTagCalls).toEqual(["product-202"]);
  });

  it("maps a createClient/cookie failure to INTERNAL_ERROR with the thrown message", async () => {
    state.createClientThrows = new Error("cookie corrupted");
    const result = await incrementPostView(203);
    expect(Object.keys(result)).toEqual(["success", "error"]);
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("unreachable");
    }
    expect(result.error).toEqual({ code: "INTERNAL_ERROR", message: "cookie corrupted" });
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("maps a JWT-bearing auth rejection to UNAUTHORIZED without touching the write path", async () => {
    state.getUserThrows = new Error("JWT malformed");
    const result = await incrementPostView(204);
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("unreachable");
    }
    expect(result.error).toEqual({ code: "UNAUTHORIZED", message: "Authentication required" });
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.tableQueries).toHaveLength(0);
  });

  it("maps any other auth rejection to INTERNAL_ERROR with its message", async () => {
    state.getUserThrows = new Error("auth service unreachable");
    const result = await incrementPostView(205);
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("unreachable");
    }
    expect(result.error).toEqual({ code: "INTERNAL_ERROR", message: "auth service unreachable" });
  });

  it("absorbs a logPostView rejection: the fire-and-forget leg cannot affect the envelope", async () => {
    state.rpcResult = { data: 6, error: null };
    state.singleResult = { data: { post_views: 5 }, error: null };
    state.logPostViewThrows = new Error("activity insert failed");
    const result = await incrementPostView(206);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({ views: 6, recorded: true });
    // Let the .catch leg run so the rejection is observed, not dangling.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

describe("post-views — getPostViewCount (read envelope, manual guard)", () => {
  it("returns the exact { views } envelope and queries posts(post_views) by id", async () => {
    state.singleResult = { data: { post_views: 17 }, error: null };
    const result = await getPostViewCount(7);
    expect(Object.keys(result)).toEqual(["success", "data"]);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({ views: 17 });
    expect(state.tableQueries).toHaveLength(1);
    expect(state.tableQueries[0].select).toBe("post_views");
    expect(state.tableQueries[0].eq).toEqual([["id", 7]]);
  });

  it("coerces a null post_views and a missing row to 0", async () => {
    state.singleResult = { data: { post_views: null }, error: null };
    const nullViews = await getPostViewCount(8);
    expect(nullViews.success).toBe(true);
    if (!nullViews.success) {
      throw new Error("unreachable");
    }
    expect(nullViews.data).toEqual({ views: 0 });

    state.singleResult = { data: null, error: null };
    const missing = await getPostViewCount(8);
    expect(missing.success).toBe(true);
    if (!missing.success) {
      throw new Error("unreachable");
    }
    expect(missing.data).toEqual({ views: 0 });
  });

  it("rejects falsy and non-positive ids without touching the client", async () => {
    for (const bad of [0, -1, NaN]) {
      expectValidationFailure(await getPostViewCount(bad));
    }
    expect(state.createClientCalls).toBe(0);
  });

  it("lets a non-integer positive id through (the manual guard has no int check)", async () => {
    state.singleResult = { data: { post_views: 2 }, error: null };
    const result = await getPostViewCount(1.5);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({ views: 2 });
    expect(state.createClientCalls).toBe(1);
  });

  it("maps a query error to INTERNAL_ERROR with the query message", async () => {
    state.singleResult = {
      data: null,
      error: { message: "permission denied for table posts" },
    };
    const result = await getPostViewCount(9);
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("unreachable");
    }
    expect(result.error).toEqual({
      code: "INTERNAL_ERROR",
      message: "permission denied for table posts",
    });
  });
});

describe("post-views — getBatchViewCounts (batch envelope, 100-id cap)", () => {
  it("rejects an empty id list with the batch validation message", async () => {
    const result = await getBatchViewCounts([]);
    expectValidationFailure(result, "Invalid post IDs (max 100)");
    expect(state.createClientCalls).toBe(0);
  });

  it("rejects more than 100 ids", async () => {
    const ids = Array.from({ length: 101 }, (_, i) => i + 1);
    const result = await getBatchViewCounts(ids);
    expectValidationFailure(result, "Invalid post IDs (max 100)");
    expect(state.createClientCalls).toBe(0);
  });

  it("accepts exactly 100 ids (boundary) and queries with .in()", async () => {
    const ids = Array.from({ length: 100 }, (_, i) => i + 1);
    state.inResult = { data: [], error: null };
    const result = await getBatchViewCounts(ids);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({});
    expect(state.tableQueries[0].select).toBe("id,post_views");
    expect(state.tableQueries[0].in).toEqual([["id", ids]]);
  });

  it("maps rows to { id: post_views || 0 } (null counts become 0)", async () => {
    state.inResult = {
      data: [
        { id: 1, post_views: 5 },
        { id: 2, post_views: null },
      ],
      error: null,
    };
    const result = await getBatchViewCounts([1, 2]);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toEqual({ 1: 5, 2: 0 });
  });

  it("maps a query error to INTERNAL_ERROR with the query message", async () => {
    state.inResult = { data: null, error: { message: "batch query failed" } };
    const result = await getBatchViewCounts([1, 2]);
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("unreachable");
    }
    expect(result.error).toEqual({ code: "INTERNAL_ERROR", message: "batch query failed" });
  });

  it("rejects (no envelope) when the input is not an array — validation precedes withErrorHandling", async () => {
    await expect(getBatchViewCounts(undefined as unknown as number[])).rejects.toThrow();
    expect(state.createClientCalls).toBe(0);
  });
});

describe("post-views — recordDetailedView (awaited activity log, no input validation)", () => {
  it("maps metadata to the activity log and resolves the void success envelope", async () => {
    state.getUserResult = { data: { user: { id: "u-1" } }, error: null };
    state.headersMap.set("user-agent", "TestAgent/1.0");
    const result = await recordDetailedView(55, {
      referrer: "https://ref.example",
      source: "search",
      duration: 1200,
      scrollDepth: 75,
    });
    expect(Object.keys(result)).toEqual(["success", "data"]);
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toBeUndefined();
    expect(state.logPostViewCalls).toHaveLength(1);
    expect(state.logPostViewCalls[0].postId).toBe(55);
    expect(state.logPostViewCalls[0].metadata).toStrictEqual({
      user_id: "u-1",
      referrer: "https://ref.example",
      source: "search",
      duration_ms: 1200,
      scroll_depth: 75,
      user_agent: "TestAgent/1.0",
    });
  });

  it("applies the documented defaults (anonymous, direct, null user_agent) and accepts postId 0 — no validation", async () => {
    const result = await recordDetailedView(0, {});
    expect(result.success).toBe(true);
    if (!result.success) {
      throw new Error("unreachable");
    }
    expect(result.data).toBeUndefined();
    expect(state.logPostViewCalls[0].metadata).toStrictEqual({
      user_id: null,
      referrer: undefined,
      source: "direct",
      duration_ms: undefined,
      scroll_depth: undefined,
      user_agent: null,
    });
  });

  it("maps a rejected awaited logPostView to INTERNAL_ERROR with its message", async () => {
    state.logPostViewThrows = new Error("activity insert failed");
    const result: DetailedResult = await recordDetailedView(56, {});
    expect(result.success).toBe(false);
    if (result.success) {
      throw new Error("unreachable");
    }
    expect(result.error).toEqual({ code: "INTERNAL_ERROR", message: "activity insert failed" });
  });
});
