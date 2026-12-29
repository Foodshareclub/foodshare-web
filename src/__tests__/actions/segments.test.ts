/**
 * Contract tests for the audience-segment action envelope
 * (src/app/actions/segments.ts).
 *
 * The contract pinned here:
 *  - envelope: every export returns ServerActionResult<T> —
 *    { success: true, data } or { success: false, error: { message, code } }
 *    (exact keys; serverActionError emits no `details`). deleteSegment's
 *    success is successVoid() — { success: true, data: undefined }.
 *  - auth: all four exports funnel through verifyAdminAccess() —
 *    no session -> { "You must be logged in", UNAUTHORIZED };
 *    session without admin role -> { "Admin access required", FORBIDDEN }.
 *    Rejection happens before any write or audit rpc.
 *  - ordering: input validation runs BEFORE the session check —
 *    createSegment zod-validates first; update/delete/refreshSegmentCount
 *    uuid-check first. An unauthenticated caller with malformed input gets
 *    VALIDATION_ERROR, not UNAUTHORIZED.
 *  - domain guards: update/delete reject missing segments (NOT_FOUND) and
 *    system segments (VALIDATION_ERROR); refreshSegmentCount re-counts
 *    active newsletter_subscribers and caches the result.
 *  - side effects on success: audit rpc log_audit_event, invalidateTag for
 *    admin + segments, revalidatePath("/admin/email") on the three mutators
 *    (refreshSegmentCount does not revalidate).
 *
 * Reachability note (origin/main f5d46b78): no non-doc source file imports
 * this module — the contract is pinned ahead of any caller wiring.
 * Test-only card: no action source edits.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

const UUID = "11111111-2222-4333-8444-555555555555";

const state = {
  user: null as { id: string } | null,
  userError: null as { message: string } | null,
  isAdmin: false,
  clientThrows: false,
  insertResult: { data: null as Record<string, unknown> | null, error: null as { message: string } | null },
  selectResult: { data: null as Record<string, unknown> | null, error: null as { message: string } | null },
  updateRowResult: { data: null as Record<string, unknown> | null, error: null as { message: string } | null },
  plainResult: { error: null as { message: string } | null },
  countResult: { count: 0 as number | null, error: null as { message: string } | null },
  rpcCalls: [] as Array<{ fn: string; params: Record<string, unknown> }>,
  insertedRows: [] as Array<{ table: string; row: Record<string, unknown> }>,
  updatedRows: [] as Array<{ table: string; row: Record<string, unknown> }>,
  deletedIds: [] as Array<{ table: string; id: unknown }>,
  eqCalls: [] as Array<{ table: string; col: string; val: unknown }>,
  invalidatedTags: [] as string[],
  revalidatedPaths: [] as string[],
};

// Chainable supabase fake: mutation verbs set the terminal result; a trailing
// .select() on an update means "return the row"; bare selects return
// selectResult (or countResult when a count option was requested).
function makeChain(table: string) {
  let mut: "none" | "insert" | "update" | "delete" = "none";
  let sawSelect = false;
  let wantsCount = false;
  const chain: Record<string, unknown> = {};
  const resolve = (): unknown => {
    if (mut === "insert") return state.insertResult;
    if (mut === "update") return sawSelect ? state.updateRowResult : state.plainResult;
    if (mut === "delete") return state.plainResult;
    return wantsCount ? state.countResult : state.selectResult;
  };
  chain.select = (cols?: string, opts?: { count?: string }) => {
    if (mut !== "none") sawSelect = true;
    if (opts?.count) wantsCount = true;
    return chain;
  };
  chain.insert = (row: Record<string, unknown>) => {
    mut = "insert";
    state.insertedRows.push({ table, row });
    return chain;
  };
  chain.update = (row: Record<string, unknown>) => {
    mut = "update";
    state.updatedRows.push({ table, row });
    return chain;
  };
  chain.delete = () => {
    mut = "delete";
    return chain;
  };
  chain.eq = (col: string, val: unknown) => {
    state.eqCalls.push({ table, col, val });
    if (mut === "delete") state.deletedIds.push({ table, id: val });
    return chain;
  };
  chain.single = () => Promise.resolve(resolve());
  chain.then = (onFulfilled?: (value: unknown) => unknown, onRejected?: (reason: unknown) => unknown) =>
    Promise.resolve(resolve()).then(onFulfilled, onRejected);
  return chain;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    if (state.clientThrows) throw new Error("session unavailable");
    return {
      auth: {
        getUser: mock(async () => ({ data: { user: state.user }, error: state.userError })),
      },
      from: (table: string) => makeChain(table),
      rpc: mock(async (fn: string, params: Record<string, unknown>) => {
        state.rpcCalls.push({ fn, params });
        return { error: null };
      }),
    };
  }),
}));

mock.module("@/lib/data/admin-check", () => ({
  checkUserIsAdmin: mock(async (userId: string) => ({
    isAdmin: state.isAdmin,
    isSuperAdmin: false,
    roles: state.isAdmin ? ["admin"] : [],
    userId,
  })),
}));

mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock((tag: string) => {
    state.invalidatedTags.push(tag);
  }),
}));

mock.module("next/cache", () => ({
  revalidatePath: mock((path: string) => {
    state.revalidatedPaths.push(path);
  }),
}));

const { createSegment, deleteSegment, refreshSegmentCount, updateSegment } = await import("@/app/actions/segments");

const asAdmin = () => {
  state.user = { id: "admin-1" };
  state.isAdmin = true;
};

const asNonAdmin = () => {
  state.user = { id: "user-1" };
  state.isAdmin = false;
};

const validCreate = {
  name: "Volunteers",
  filterRules: [{ field: "city", operator: "equals" as const, value: "Auckland" }],
};

const expectEnvelopeError = (
  r: { success: boolean; error?: { message: string; code: string } },
  message: string,
  code: string,
) => {
  expect(r.success).toBe(false);
  // Exact-shape equality: pins that no extra keys (e.g. details) ride along.
  expect(r).toEqual({ success: false, error: { message, code } });
};

const reset = () => {
  state.user = null;
  state.userError = null;
  state.isAdmin = false;
  state.clientThrows = false;
  state.insertResult = { data: null, error: null };
  state.selectResult = { data: null, error: null };
  state.updateRowResult = { data: null, error: null };
  state.plainResult = { error: null };
  state.countResult = { count: 0, error: null };
  state.rpcCalls = [];
  state.insertedRows = [];
  state.updatedRows = [];
  state.deletedIds = [];
  state.eqCalls = [];
  state.invalidatedTags = [];
  state.revalidatedPaths = [];
};

describe("segments action envelope", () => {
  beforeEach(reset);

  describe("createSegment", () => {
    it("rejects an unauthenticated caller before any write", async () => {
      const r = await createSegment(validCreate);
      expectEnvelopeError(r, "You must be logged in", "UNAUTHORIZED");
      expect(state.insertedRows).toHaveLength(0);
      expect(state.rpcCalls).toHaveLength(0);
    });

    it("rejects a non-admin caller", async () => {
      asNonAdmin();
      const r = await createSegment(validCreate);
      expectEnvelopeError(r, "Admin access required", "FORBIDDEN");
      expect(state.insertedRows).toHaveLength(0);
    });

    it("validates input before consulting the session", async () => {
      // Unauthenticated + malformed input -> validation error wins, pinning
      // the zod-before-auth ordering.
      const r = await createSegment({ name: "", filterRules: [] });
      expectEnvelopeError(r, "Segment name is required", "VALIDATION_ERROR");
    });

    it("creates a segment, normalizing the payload and logging the audit event", async () => {
      asAdmin();
      state.insertResult = { data: { id: "seg-1", name: "Volunteers", cached_count: null }, error: null };
      const r = await createSegment({
        name: "  Volunteers  ",
        description: "  Food heroes  ",
        filterRules: validCreate.filterRules,
      });
      expect(r).toEqual({ success: true, data: { id: "seg-1", name: "Volunteers", cachedCount: 0 } });

      expect(state.insertedRows).toHaveLength(1);
      expect(state.insertedRows[0].table).toBe("audience_segments");
      expect(state.insertedRows[0].row).toEqual({
        name: "Volunteers",
        description: "Food heroes",
        filter_rules: validCreate.filterRules,
        color: "#6366f1",
        icon_name: "users",
        is_system: false,
        created_by: "admin-1",
      });

      expect(state.rpcCalls).toHaveLength(1);
      expect(state.rpcCalls[0]).toEqual({
        fn: "log_audit_event",
        params: {
          p_user_id: "admin-1",
          p_action: "CREATE",
          p_resource_type: "segment",
          p_resource_id: "seg-1",
          p_metadata: { name: "Volunteers", rulesCount: 1 },
        },
      });

      expect(state.invalidatedTags).toContain("admin");
      expect(state.invalidatedTags).toContain("segments");
      expect(state.revalidatedPaths).toEqual(["/admin/email"]);

      // cached_count coalesces to 0 when null, passes through when set.
      state.insertResult = { data: { id: "seg-2", name: "Volunteers", cached_count: 42 }, error: null };
      const r2 = await createSegment(validCreate);
      expect(r2).toEqual({ success: true, data: { id: "seg-2", name: "Volunteers", cachedCount: 42 } });
    });

    it("maps an insert failure to DATABASE_ERROR", async () => {
      asAdmin();
      state.insertResult = { data: null, error: { message: "duplicate key" } };
      const r = await createSegment(validCreate);
      expectEnvelopeError(r, "duplicate key", "DATABASE_ERROR");
    });

    it("maps a thrown session error to UNKNOWN_ERROR", async () => {
      state.clientThrows = true;
      const r = await createSegment(validCreate);
      expectEnvelopeError(r, "Failed to create segment", "UNKNOWN_ERROR");
    });
  });

  describe("updateSegment", () => {
    it("uuid-checks before consulting the session", async () => {
      // Unauthenticated + malformed id -> validation error wins.
      const r = await updateSegment("not-a-uuid", { name: "x" });
      expectEnvelopeError(r, "Invalid segment ID", "VALIDATION_ERROR");
    });

    it("rejects an unauthenticated caller", async () => {
      const r = await updateSegment(UUID, { name: "x" });
      expectEnvelopeError(r, "You must be logged in", "UNAUTHORIZED");
      expect(state.updatedRows).toHaveLength(0);
    });

    it("rejects a non-admin caller", async () => {
      asNonAdmin();
      const r = await updateSegment(UUID, { name: "x" });
      expectEnvelopeError(r, "Admin access required", "FORBIDDEN");
    });

    it("rejects a missing segment", async () => {
      asAdmin();
      state.selectResult = { data: null, error: null };
      const r = await updateSegment(UUID, { name: "x" });
      expectEnvelopeError(r, "Segment not found", "NOT_FOUND");
    });

    it("refuses to modify system segments", async () => {
      asAdmin();
      state.selectResult = { data: { is_system: true, name: "All" }, error: null };
      const r = await updateSegment(UUID, { name: "x" });
      expectEnvelopeError(r, "Cannot modify system segments", "VALIDATION_ERROR");
    });

    it("updates a segment with trimmed fields and an audit event", async () => {
      asAdmin();
      state.selectResult = { data: { is_system: false, name: "Volunteers" }, error: null };
      state.updateRowResult = { data: { id: UUID, name: "Hero volunteers", cached_count: 7 }, error: null };
      const r = await updateSegment(UUID, { name: "  Hero volunteers  " });
      expect(r).toEqual({ success: true, data: { id: UUID, name: "Hero volunteers", cachedCount: 7 } });

      expect(state.updatedRows).toHaveLength(1);
      const row = state.updatedRows[0].row as Record<string, unknown>;
      expect(row.name).toBe("Hero volunteers");
      expect(typeof row.updated_at).toBe("string");

      expect(state.rpcCalls).toHaveLength(1);
      expect(state.rpcCalls[0].params).toMatchObject({
        p_action: "UPDATE",
        p_resource_type: "segment",
        p_resource_id: UUID,
        p_metadata: { changes: ["name"] },
      });
      expect(state.invalidatedTags).toContain("admin");
      expect(state.invalidatedTags).toContain("segments");
      expect(state.revalidatedPaths).toEqual(["/admin/email"]);
    });

    it("maps an update failure to DATABASE_ERROR", async () => {
      asAdmin();
      state.selectResult = { data: { is_system: false, name: "Volunteers" }, error: null };
      state.updateRowResult = { data: null, error: { message: "boom" } };
      const r = await updateSegment(UUID, { name: "x" });
      expectEnvelopeError(r, "boom", "DATABASE_ERROR");
    });
  });

  describe("deleteSegment", () => {
    it("uuid-checks before consulting the session", async () => {
      const r = await deleteSegment("");
      expectEnvelopeError(r, "Invalid segment ID", "VALIDATION_ERROR");
    });

    it("rejects an unauthenticated caller", async () => {
      const r = await deleteSegment(UUID);
      expectEnvelopeError(r, "You must be logged in", "UNAUTHORIZED");
      expect(state.deletedIds).toHaveLength(0);
    });

    it("rejects a non-admin caller", async () => {
      asNonAdmin();
      const r = await deleteSegment(UUID);
      expectEnvelopeError(r, "Admin access required", "FORBIDDEN");
    });

    it("rejects a missing segment", async () => {
      asAdmin();
      state.selectResult = { data: null, error: null };
      const r = await deleteSegment(UUID);
      expectEnvelopeError(r, "Segment not found", "NOT_FOUND");
    });

    it("refuses to delete system segments", async () => {
      asAdmin();
      state.selectResult = { data: { is_system: true, name: "All" }, error: null };
      const r = await deleteSegment(UUID);
      expectEnvelopeError(r, "Cannot delete system segments", "VALIDATION_ERROR");
    });

    it("deletes a segment and returns the void success envelope", async () => {
      asAdmin();
      state.selectResult = { data: { is_system: false, name: "Volunteers" }, error: null };
      const r = await deleteSegment(UUID);
      expect(r.success).toBe(true);
      expect(r).toEqual({ success: true, data: undefined });
      expect("data" in r).toBe(true);

      expect(state.deletedIds).toEqual([{ table: "audience_segments", id: UUID }]);
      expect(state.rpcCalls).toHaveLength(1);
      expect(state.rpcCalls[0].params).toMatchObject({
        p_action: "DELETE",
        p_resource_type: "segment",
        p_resource_id: UUID,
        p_metadata: { name: "Volunteers" },
      });
      expect(state.invalidatedTags).toContain("admin");
      expect(state.invalidatedTags).toContain("segments");
      expect(state.revalidatedPaths).toEqual(["/admin/email"]);
    });

    it("maps a delete failure to DATABASE_ERROR", async () => {
      asAdmin();
      state.selectResult = { data: { is_system: false, name: "Volunteers" }, error: null };
      state.plainResult = { error: { message: "fk violation" } };
      const r = await deleteSegment(UUID);
      expectEnvelopeError(r, "fk violation", "DATABASE_ERROR");
    });
  });

  describe("refreshSegmentCount", () => {
    it("uuid-checks before consulting the session", async () => {
      const r = await refreshSegmentCount("nope");
      expectEnvelopeError(r, "Invalid segment ID", "VALIDATION_ERROR");
    });

    it("rejects an unauthenticated caller", async () => {
      const r = await refreshSegmentCount(UUID);
      expectEnvelopeError(r, "You must be logged in", "UNAUTHORIZED");
    });

    it("rejects a non-admin caller", async () => {
      asNonAdmin();
      const r = await refreshSegmentCount(UUID);
      expectEnvelopeError(r, "Admin access required", "FORBIDDEN");
    });

    it("rejects a missing segment", async () => {
      asAdmin();
      state.selectResult = { data: null, error: null };
      const r1 = await refreshSegmentCount(UUID);
      expectEnvelopeError(r1, "Segment not found", "NOT_FOUND");

      state.selectResult = { data: null, error: { message: "gone" } };
      const r2 = await refreshSegmentCount(UUID);
      expectEnvelopeError(r2, "Segment not found", "NOT_FOUND");
    });

    it("counts active subscribers, caches the count, and logs the audit event", async () => {
      asAdmin();
      state.selectResult = { data: { filter_rules: validCreate.filterRules }, error: null };
      state.countResult = { count: 42, error: null };
      const r = await refreshSegmentCount(UUID);
      expect(r).toEqual({ success: true, data: 42 });

      const countUpdate = state.updatedRows.find((u) => u.table === "audience_segments" && "cached_count" in u.row);
      expect(countUpdate?.row.cached_count).toBe(42);

      expect(state.rpcCalls).toHaveLength(1);
      expect(state.rpcCalls[0].params).toMatchObject({
        p_action: "REFRESH_COUNT",
        p_resource_type: "segment",
        p_resource_id: UUID,
        p_metadata: { newCount: 42 },
      });
      expect(state.invalidatedTags).toContain("admin");
      expect(state.invalidatedTags).toContain("segments");
      expect(state.revalidatedPaths).toHaveLength(0);

      // null count coalesces to 0.
      reset();
      asAdmin();
      state.selectResult = { data: { filter_rules: validCreate.filterRules }, error: null };
      state.countResult = { count: null, error: null };
      const r2 = await refreshSegmentCount(UUID);
      expect(r2).toEqual({ success: true, data: 0 });
    });

    it("maps a count failure to DATABASE_ERROR", async () => {
      asAdmin();
      state.selectResult = { data: { filter_rules: validCreate.filterRules }, error: null };
      state.countResult = { count: null, error: { message: "count blew up" } };
      const r = await refreshSegmentCount(UUID);
      expectEnvelopeError(r, "count blew up", "DATABASE_ERROR");
    });
  });
});
