/* oxlint-disable unicorn/no-thenable -- Supabase query builder mocks must be thenable. */
/**
 * Contract tests for the reports action envelope (src/app/actions/reports.ts).
 *
 * Test-gap card t_fb345349 — fetch-first scan of origin/main (f5d46b78)
 * confirmed 0 test imports for actions/reports in src/__tests__. The module
 * has TWO runtime exports (createPostReport, resolvePostReport); its actual
 * contract, pinned here:
 *
 *  - envelope: the PRIMARY ActionResult system — { success: true, data } on
 *    success; { success: false, error: { code, message, details? } } on
 *    failure. NOT the inline { success, error?: string } shape, and not
 *    ServerActionResult.
 *  - schema: zod validation runs BEFORE any session touch (validateWithSchema
 *    returns the VALIDATION_ERROR envelope; createClient is never called on a
 *    validation failure). error.details maps field -> messages.
 *  - auth boundary (REAL session surface on BOTH exports, verified present on
 *    origin/main): supabase.auth.getUser() — a missing user throws
 *    "Authentication required". resolvePostReport adds the admin guard:
 *    checkUserIsAdmin(session user id) — a non-admin throws "Admin access
 *    required". NOTE (pinned, not fixed): these messages do NOT match
 *    withErrorHandling's UNAUTHORIZED substring branches
 *    ("not authenticated"/"JWT"), so both rejections surface as
 *    INTERNAL_ERROR carrying the original message. The moderator/admin id
 *    always comes from the session, never from input.
 *  - createPostReport flow: duplicate-report probe (post_id + reporter_id) ->
 *    post lookup -> insert {post_id, reporter_id, reason, description,
 *    status:"pending"} -> best-effort AI analysis via POST
 *    ${APP_URL}/api/moderation/analyze (failure never fails the action) ->
 *    verdict write rides the SERVICE-ROLE admin client (ai_analysis,
 *    ai_severity_score, ai_recommended_action, ai_confidence; eq id + status
 *    pending) -> invalidate CACHE_TAGS.ADMIN -> { id, aiAnalyzed }.
 *  - resolvePostReport flow: report lookup -> resolved-status probe ->
 *    update {status:"resolved", moderator_id, moderator_action,
 *    moderator_notes, resolved_at} -> post_hidden/post_removed deactivate the
 *    post + invalidate PRODUCTS/PRODUCT(id) -> invalidate ADMIN -> audit via
 *    logAdminAction("resolve_post_report", ...) -> data: undefined.
 *  - error paths: thrown Errors surface as INTERNAL_ERROR with the original
 *    message (duplicate report, post/report not found, already resolved,
 *    insert/update db errors); AI failure degrades aiAnalyzed to false
 *    without failing the envelope; a failed verdict write keeps the success
 *    envelope with aiAnalyzed=false.
 *
 * Auth-guard mutation check (card acceptance): deleting the `!user` throw
 * reddens the unauthenticated tests; deleting the `!isAdmin` throw reddens
 * the non-admin test — see the card comment for the recorded run.
 */
import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";

const USER_ID = "user-1";
const POST_ID = 7;
const REPORT_ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const NEW_REPORT_ID = "report-9";

type DbError = { message: string } | null;
type QueryResult = { data: unknown; error: DbError };

interface OpCall {
  table: string;
  op: string;
  filters: Array<[string, unknown]>;
  payload?: Record<string, unknown>;
}

const AI_RESULT = {
  analysis: {
    summary: "Likely spam",
    categories: ["spam"],
    reasoning: "Keyword overlap with banned patterns",
    suggestedAction: "review",
    riskFactors: ["keyword-match"],
  },
  severityScore: 7,
  recommendedAction: "under_review",
  confidence: 0.9,
};

const state = {
  user: null as { id: string } | null,
  getUserCalls: 0,
  sessionClientCalls: 0,
  isAdmin: false,
  adminCheckCalls: 0,
  adminCheckedWith: [] as string[],
  auditCalls: [] as Array<{
    action: string;
    resourceType: string;
    resourceId: string;
    adminId: string;
    metadata: Record<string, unknown>;
  }>,
  ops: [] as OpCall[],
  adminOps: [] as OpCall[],
  invalidateTags: [] as string[],
  fetchCalls: [] as Array<{ url: string; method: string; body: unknown }>,
  fetchImpl: null as null | (() => Promise<Response>),
  existingReport: { data: null, error: null } as QueryResult,
  post: { data: null, error: null } as QueryResult,
  insertResult: { data: null, error: null } as QueryResult,
  report: { data: null, error: null } as QueryResult,
  modUpdateResult: { data: null, error: null } as QueryResult,
  verdictResult: { data: null, error: null } as QueryResult,
};

function resetState() {
  state.user = { id: USER_ID };
  state.getUserCalls = 0;
  state.sessionClientCalls = 0;
  state.isAdmin = false;
  state.adminCheckCalls = 0;
  state.adminCheckedWith = [];
  state.auditCalls = [];
  state.ops = [];
  state.adminOps = [];
  state.invalidateTags = [];
  state.fetchCalls = [];
  state.fetchImpl = async () => new Response(JSON.stringify(AI_RESULT), { status: 200 });
  state.existingReport = { data: null, error: null };
  state.post = { data: null, error: null };
  state.insertResult = { data: null, error: null };
  state.report = { data: null, error: null };
  state.modUpdateResult = { data: null, error: null };
  state.verdictResult = { data: null, error: null };
}

function sessionResponder(call: OpCall): QueryResult {
  if (call.table === "post_reports" && call.op === "select") {
    // The duplicate-report probe filters on reporter_id; the resolve-path
    // report lookup filters on id.
    return call.filters.some(([column]) => column === "reporter_id") ? state.existingReport : state.report;
  }
  if (call.table === "posts" && call.op === "select") return state.post;
  if (call.table === "post_reports" && call.op === "insert") return state.insertResult;
  if (call.table === "post_reports" && call.op === "update") return state.modUpdateResult;
  return { data: null, error: null };
}

// The fake query chain records the operation and resolves terminal calls
// (single() or a bare await) through the given responder.
function makeChain(table: string, sink: OpCall[], responder: (call: OpCall) => QueryResult) {
  const call: OpCall = { table, op: "", filters: [] };
  const chain: Record<string, unknown> = {};
  const reg = (op: string, ...args: unknown[]) => {
    if (call.op === "") {
      // First terminal-introducing method of this chain: record once. Later
      // chained calls (select/eq after insert/update) enrich the same op.
      call.op = op;
      if (op === "insert" || op === "update") call.payload = args[0] as Record<string, unknown>;
      sink.push(call);
    }
    return chain;
  };
  chain.select = (...args: unknown[]) => reg("select", ...args);
  chain.insert = (...args: unknown[]) => reg("insert", ...args);
  chain.update = (...args: unknown[]) => reg("update", ...args);
  chain.delete = () => reg("delete");
  chain.eq = (column: string, value: unknown) => {
    call.filters.push([column, value]);
    return chain;
  };
  chain.single = () => Promise.resolve(responder(call));
  // Bare `await chain` (update().eq(), insert()) resolves the same way.
  chain.then = (onfulfilled: (value: QueryResult) => unknown, onrejected?: (reason: unknown) => unknown) =>
    Promise.resolve(responder(call)).then(onfulfilled, onrejected);
  return chain;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    state.sessionClientCalls += 1;
    return {
      auth: {
        getUser: mock(async () => {
          state.getUserCalls += 1;
          return { data: { user: state.user }, error: null };
        }),
      },
      from: (table: string) => makeChain(table, state.ops, sessionResponder),
    };
  }),
}));

// The AI verdict write rides the service-role admin client — scripted
// separately from the session client's tables.
mock.module("@/lib/supabase/admin", () => ({
  createAdminClient: mock(() => ({
    from: (table: string) => makeChain(table, state.adminOps, () => state.verdictResult),
  })),
}));

// admin-check is mocked at its module boundary: the tests pin how reports.ts
// REACTS to each admin outcome, not admin-check's internals. reports.ts
// imports checkUserIsAdmin + logAdminAction from this module.
mock.module("@/lib/data/admin-check", () => ({
  checkUserIsAdmin: mock(async (userId: string) => {
    state.adminCheckCalls += 1;
    state.adminCheckedWith.push(userId);
    return { isAdmin: state.isAdmin, isSuperAdmin: false, roles: state.isAdmin ? ["admin"] : [], userId };
  }),
  logAdminAction: mock(
    async (
      action: string,
      resourceType: string,
      resourceId: string,
      adminId: string,
      metadata: Record<string, unknown> = {},
    ) => {
      state.auditCalls.push({ action, resourceType, resourceId, adminId, metadata });
    },
  ),
}));

// cache-invalidation imports "server-only"; mocked so the tag spy is
// observable without pulling the server-only module into the test runtime.
mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock((tag: string) => {
    state.invalidateTags.push(tag);
  }),
}));

const { createPostReport, resolvePostReport } = await import("@/app/actions/reports");

// The AI leg fetches the moderation endpoint; scripted per test.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
  state.fetchCalls.push({
    url: String(input),
    method: init?.method ?? "GET",
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  });
  return state.fetchImpl!();
}) as unknown as typeof fetch;

// withErrorHandling console.logs every call and console.errors every failure;
// silence for the suite and restore afterwards so sibling files keep the
// real loggers.
const realConsoleLog = console.log;
const realConsoleError = console.error;
console.log = (() => {}) as typeof console.log;
console.error = (() => {}) as typeof console.error;

afterAll(() => {
  globalThis.fetch = realFetch;
  console.log = realConsoleLog;
  console.error = realConsoleError;
});

beforeEach(resetState);

type FailureShape = { code: string; message: string; details?: Record<string, string[]> };

function expectFailure(result: unknown, code: string, message: string): FailureShape {
  expect((result as { success: boolean }).success).toBe(false);
  const error = (result as { error: FailureShape }).error;
  expect(error.code).toBe(code);
  expect(error.message).toBe(message);
  return error;
}

function opsOf(op: string): OpCall[] {
  return state.ops.filter((call) => call.op === op);
}

const validCreate = { post_id: POST_ID, reason: "spam" as const };

function validResolve(
  action: "dismissed" | "warning_sent" | "post_hidden" | "post_removed" | "user_banned" = "dismissed",
) {
  return { report_id: REPORT_ID, action };
}

const pendingReport = { id: REPORT_ID, post_id: POST_ID, status: "pending" };
const existingPost = {
  id: POST_ID,
  post_name: "Sourdough",
  post_description: "Fresh loaf",
  post_type: "food",
  profile_id: "profile-1",
};

// ============================================================================
// Schema — validation precedes any session touch
// ============================================================================

describe("reports — schema (zod validation precedes any session touch)", () => {
  it("createPostReport rejects a non-positive post_id with a VALIDATION_ERROR envelope", async () => {
    const result = await createPostReport({ post_id: 0, reason: "spam" } as never);
    const error = expectFailure(result, "VALIDATION_ERROR", "Validation failed");
    expect(Object.keys(error.details ?? {})).toContain("post_id");
    expect(state.sessionClientCalls).toBe(0);
    expect(state.ops).toEqual([]);
  });

  it("createPostReport rejects an unknown reason and names the field", async () => {
    const result = await createPostReport({ post_id: POST_ID, reason: "vibes" } as never);
    const error = expectFailure(result, "VALIDATION_ERROR", "Validation failed");
    expect(error.details?.reason).toContain("Invalid report reason");
    expect(state.sessionClientCalls).toBe(0);
  });

  it("createPostReport rejects an oversized description (>1000)", async () => {
    const result = await createPostReport({ post_id: POST_ID, reason: "spam", description: "x".repeat(1001) } as never);
    const error = expectFailure(result, "VALIDATION_ERROR", "Validation failed");
    expect(Object.keys(error.details ?? {})).toContain("description");
    expect(state.sessionClientCalls).toBe(0);
  });

  it("resolvePostReport rejects a non-uuid report_id", async () => {
    const result = await resolvePostReport({ report_id: "not-a-uuid", action: "dismissed" } as never);
    const error = expectFailure(result, "VALIDATION_ERROR", "Validation failed");
    expect(error.details?.report_id ?? []).toHaveLength(1);
    expect(state.sessionClientCalls).toBe(0);
  });

  it("resolvePostReport rejects an unknown action", async () => {
    const result = await resolvePostReport({ report_id: REPORT_ID, action: "yeeted" } as never);
    expectFailure(result, "VALIDATION_ERROR", "Validation failed");
    expect(state.sessionClientCalls).toBe(0);
  });

  it("resolvePostReport rejects oversized notes (>500)", async () => {
    const result = await resolvePostReport({
      report_id: REPORT_ID,
      action: "dismissed",
      notes: "x".repeat(501),
    } as never);
    const error = expectFailure(result, "VALIDATION_ERROR", "Validation failed");
    expect(Object.keys(error.details ?? {})).toContain("notes");
    expect(state.sessionClientCalls).toBe(0);
  });

  it("the failure envelope has exactly success+error keys; error carries code/message/details", async () => {
    const result = (await createPostReport({ post_id: -1, reason: "spam" } as never)) as Record<string, unknown>;
    expect(Object.keys(result).sort()).toEqual(["error", "success"]);
    expect(Object.keys(result.error as Record<string, unknown>).sort()).toEqual(["code", "details", "message"]);
  });
});

// ============================================================================
// Auth boundary — real session surface on both exports
// ============================================================================

describe("reports — auth boundary (real session surface on both exports)", () => {
  it("createPostReport rejects an unauthenticated caller before any table op", async () => {
    state.user = null;
    const result = await createPostReport(validCreate);
    // "Authentication required" does NOT match withErrorHandling's
    // UNAUTHORIZED substrings ("not authenticated"/"JWT") — the rejection is
    // pinned as INTERNAL_ERROR carrying the original message.
    expectFailure(result, "INTERNAL_ERROR", "Authentication required");
    expect(state.getUserCalls).toBe(1);
    expect(state.ops).toEqual([]);
    expect(state.fetchCalls).toEqual([]);
  });

  it("resolvePostReport rejects an unauthenticated caller before the admin check", async () => {
    state.user = null;
    const result = await resolvePostReport(validResolve());
    expectFailure(result, "INTERNAL_ERROR", "Authentication required");
    expect(state.adminCheckCalls).toBe(0);
    expect(state.ops).toEqual([]);
  });

  it("resolvePostReport rejects a non-admin session user and consults admin-check with the SESSION id", async () => {
    state.isAdmin = false;
    const result = await resolvePostReport(validResolve());
    expectFailure(result, "INTERNAL_ERROR", "Admin access required");
    expect(state.adminCheckedWith).toEqual([USER_ID]);
    expect(state.ops).toEqual([]);
    expect(state.auditCalls).toEqual([]);
  });
});

// ============================================================================
// createPostReport — envelope (success + error paths)
// ============================================================================

describe("reports — createPostReport envelope", () => {
  it("creates the report, runs AI analysis, writes the verdict on the admin client, invalidates admin caches", async () => {
    state.existingReport = { data: null, error: null };
    state.post = { data: existingPost, error: null };
    state.insertResult = { data: { id: NEW_REPORT_ID }, error: null };
    const original = process.env.NEXT_PUBLIC_APP_URL;
    process.env.NEXT_PUBLIC_APP_URL = "https://app.test";
    try {
      const result = await createPostReport({ post_id: POST_ID, reason: "spam", description: "looks botted" });
      expect(result).toEqual({ success: true, data: { id: NEW_REPORT_ID, aiAnalyzed: true } });
      expect(Object.keys(result).sort()).toEqual(["data", "success"]);
    } finally {
      if (original === undefined) {
        delete process.env.NEXT_PUBLIC_APP_URL;
      } else {
        process.env.NEXT_PUBLIC_APP_URL = original;
      }
    }

    // Duplicate-report probe is scoped to the SESSION user, never to input.
    const dupProbe = state.ops[0];
    expect(dupProbe.table).toBe("post_reports");
    expect(dupProbe.op).toBe("select");
    expect(dupProbe.filters).toEqual([
      ["post_id", POST_ID],
      ["reporter_id", USER_ID],
    ]);

    // Insert payload: reporter id from the session; status pinned pending.
    const insert = opsOf("insert")[0];
    expect(insert.payload).toMatchObject({ post_id: POST_ID, reporter_id: USER_ID, reason: "spam", status: "pending" });

    // AI leg: exact endpoint + body derived from the post and the report.
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0].url).toBe("https://app.test/api/moderation/analyze");
    expect(state.fetchCalls[0].method).toBe("POST");
    expect(state.fetchCalls[0].body).toMatchObject({ postTitle: "Sourdough", reportReason: "spam" });

    // Verdict write rides the service-role admin client, guarded to pending.
    expect(state.adminOps).toHaveLength(1);
    expect(state.adminOps[0].table).toBe("post_reports");
    expect(state.adminOps[0].payload).toEqual({
      ai_analysis: AI_RESULT.analysis,
      ai_severity_score: AI_RESULT.severityScore,
      ai_recommended_action: AI_RESULT.recommendedAction,
      ai_confidence: AI_RESULT.confidence,
    });
    expect(state.adminOps[0].filters).toEqual([
      ["id", NEW_REPORT_ID],
      ["status", "pending"],
    ]);

    expect(state.invalidateTags).toEqual(["admin"]);
  });

  it("rejects a duplicate report by the same session user", async () => {
    state.existingReport = { data: { id: "r-old" }, error: null };
    const result = await createPostReport(validCreate);
    expectFailure(result, "INTERNAL_ERROR", "You have already reported this post");
    expect(opsOf("insert")).toEqual([]);
    expect(state.fetchCalls).toEqual([]);
    expect(state.invalidateTags).toEqual([]);
  });

  it("rejects when the reported post does not exist", async () => {
    state.post = { data: null, error: null };
    const result = await createPostReport(validCreate);
    expectFailure(result, "INTERNAL_ERROR", "Post not found");
    expect(opsOf("insert")).toEqual([]);
  });

  it("surfaces an insert database error message verbatim", async () => {
    state.post = { data: existingPost, error: null };
    state.insertResult = { data: null, error: { message: "duplicate key value violates unique constraint" } };
    const result = await createPostReport(validCreate);
    expectFailure(result, "INTERNAL_ERROR", "duplicate key value violates unique constraint");
  });

  it("degrades to aiAnalyzed=false when the AI fetch throws — the report still succeeds", async () => {
    state.post = { data: existingPost, error: null };
    state.insertResult = { data: { id: NEW_REPORT_ID }, error: null };
    state.fetchImpl = async () => {
      throw new Error("network down");
    };
    const result = await createPostReport(validCreate);
    expect(result).toEqual({ success: true, data: { id: NEW_REPORT_ID, aiAnalyzed: false } });
    expect(state.adminOps).toEqual([]);
  });

  it("degrades to aiAnalyzed=false when the AI endpoint answers non-ok", async () => {
    state.post = { data: existingPost, error: null };
    state.insertResult = { data: { id: NEW_REPORT_ID }, error: null };
    state.fetchImpl = async () => new Response(null, { status: 500 });
    const result = await createPostReport(validCreate);
    expect(result).toEqual({ success: true, data: { id: NEW_REPORT_ID, aiAnalyzed: false } });
  });

  it("keeps the success envelope when the verdict write fails, with aiAnalyzed=false", async () => {
    state.post = { data: existingPost, error: null };
    state.insertResult = { data: { id: NEW_REPORT_ID }, error: null };
    state.verdictResult = { data: null, error: { message: "verdict write refused" } };
    const result = await createPostReport(validCreate);
    expect(result).toEqual({ success: true, data: { id: NEW_REPORT_ID, aiAnalyzed: false } });
    expect(state.adminOps).toHaveLength(1);
    expect(state.invalidateTags).toEqual(["admin"]);
  });
});

// ============================================================================
// resolvePostReport — envelope (success + error paths)
// ============================================================================

describe("reports — resolvePostReport envelope", () => {
  function scriptPendingReport() {
    state.isAdmin = true;
    state.report = { data: { ...pendingReport }, error: null };
  }

  it("resolves a dismissed action: moderator fields from the session, audit logged, admin caches invalidated", async () => {
    scriptPendingReport();
    const result = await resolvePostReport(validResolve("dismissed"));
    expect((result as { success: boolean }).success).toBe(true);
    expect((result as { data?: unknown }).data).toBeUndefined();
    expect(Object.keys(result).sort()).toEqual(["data", "success"]);

    const update = opsOf("update").find((call) => call.table === "post_reports");
    expect(update?.payload).toMatchObject({ status: "resolved", moderator_id: USER_ID, moderator_action: "dismissed" });
    expect(update?.filters).toEqual([["id", REPORT_ID]]);
    const resolvedAt = update?.payload?.resolved_at;
    expect(typeof resolvedAt).toBe("string");
    expect(Number.isFinite(Date.parse(resolvedAt as string))).toBe(true);

    // dismissed does not touch the post
    expect(opsOf("update").filter((call) => call.table === "posts")).toEqual([]);
    expect(state.invalidateTags).toEqual(["admin"]);

    expect(state.auditCalls).toEqual([
      {
        action: "resolve_post_report",
        resourceType: "post_report",
        resourceId: REPORT_ID,
        adminId: USER_ID,
        metadata: { action: "dismissed", post_id: POST_ID, prior_status: "pending" },
      },
    ]);
  });

  it("post_removed deactivates the post and invalidates products + product + admin tags in order", async () => {
    scriptPendingReport();
    const result = await resolvePostReport(validResolve("post_removed"));
    expect((result as { success: boolean }).success).toBe(true);

    const postUpdate = opsOf("update").find((call) => call.table === "posts");
    expect(postUpdate?.payload).toEqual({ is_active: false });
    expect(postUpdate?.filters).toEqual([["id", POST_ID]]);
    expect(state.invalidateTags).toEqual(["products", `product-${POST_ID}`, "admin"]);
    expect(state.auditCalls).toHaveLength(1);
  });

  it("user_banned resolves without touching the post", async () => {
    scriptPendingReport();
    await resolvePostReport(validResolve("user_banned"));
    expect(opsOf("update").filter((call) => call.table === "posts")).toEqual([]);
    expect(state.invalidateTags).toEqual(["admin"]);
  });

  it("rejects when the report does not exist", async () => {
    state.isAdmin = true;
    state.report = { data: null, error: null };
    const result = await resolvePostReport(validResolve());
    expectFailure(result, "INTERNAL_ERROR", "Report not found");
    expect(opsOf("update")).toEqual([]);
  });

  it("rejects an already-resolved report", async () => {
    state.isAdmin = true;
    state.report = { data: { ...pendingReport, status: "resolved" }, error: null };
    const result = await resolvePostReport(validResolve());
    expectFailure(result, "INTERNAL_ERROR", "Report already resolved");
    expect(opsOf("update")).toEqual([]);
  });

  it("surfaces an update database error and stops before audit + invalidation", async () => {
    scriptPendingReport();
    state.modUpdateResult = { data: null, error: { message: "update refused" } };
    const result = await resolvePostReport(validResolve());
    expectFailure(result, "INTERNAL_ERROR", "update refused");
    expect(state.auditCalls).toEqual([]);
    expect(state.invalidateTags).toEqual([]);
  });
});
