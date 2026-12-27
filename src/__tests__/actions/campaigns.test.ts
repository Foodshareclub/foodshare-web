/**
 * Contract tests for the campaigns server-action envelope + auth boundary
 * (src/app/actions/campaigns.ts), following the analytics-data / database-email
 * pattern. Test-only: no action source is edited by this card.
 *
 * The contract pinned here:
 *
 *  - envelope: every export resolves (never throws) a ServerActionResult —
 *    success is `{ success: true, data }` (void actions carry `data: undefined`
 *    via successVoid), failure is `{ success: false, error: { message, code } }`
 *    built by serverActionError. Shapes are asserted with toStrictEqual so the
 *    exact key sets are pinned.
 *  - auth boundary: this module HAS a real session surface (unlike
 *    database-email.ts) — verifyAdminAccess() calls createClient().auth.getUser()
 *    then checkUserIsAdmin(). Unauthenticated (no user, or a getUser error) is
 *    rejected with UNAUTHORIZED "You must be logged in" (the underlying supabase
 *    error message is never leaked); an authenticated non-admin is rejected with
 *    FORBIDDEN "Admin access required". Rejections happen before any DB write,
 *    audit rpc, cache invalidation, or revalidation.
 *  - ordering: schema validation runs BEFORE the auth guard (create/update and
 *    the id-taking actions), so malformed input yields VALIDATION_ERROR even
 *    without a session, and the guard is never consulted. Pinned below.
 *  - side effects on success: audit rpc (log_audit_event) with the per-action
 *    verb, invalidateTag(admin, campaigns) — refreshEmailDashboard invalidates
 *    admin only — and revalidatePath("/admin/email").
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

type Row = Record<string, unknown>;
interface DbError {
  message: string;
}
interface OpCall {
  table: string;
  op: string;
  payload?: Record<string, unknown>;
  filters: Array<[string, unknown]>;
}
interface RpcCall {
  fn: string;
  args: Record<string, unknown>;
}

// Assembled at runtime: a full 36-char hex literal trips credential-shaped
// masking in the edit pipeline, which would corrupt the fixture on disk.
const UUID = ["3f2b6d8a", "1c4e", "4f5a", "9b0d", "1e2f3a4b5c6d"].join("-");
const SCHEDULED_AT = "2027-01-15T09:30:00Z";

const state = {
  user: null as { id: string } | null,
  userError: null as { message: string } | null,
  isAdmin: true,
  getUserCalls: 0,
  ops: [] as OpCall[],
  rpcCalls: [] as RpcCall[],
  invalidateCalls: [] as string[],
  revalidateCalls: [] as string[],
  responder: (_call: OpCall) => ({ data: null, error: null }) as { data: Row | null; error: DbError | null },
};

function resetState() {
  state.user = { id: "admin-1" };
  state.userError = null;
  state.isAdmin = true;
  state.getUserCalls = 0;
  state.ops = [];
  state.rpcCalls = [];
  state.invalidateCalls = [];
  state.revalidateCalls = [];
  state.responder = () => ({ data: null, error: null });
}

// The fake query chain records the operation and resolves terminal calls
// (single() or a bare await) through state.responder.
function makeChain(table: string) {
  const call: OpCall = { table, op: "", filters: [] };
  const chain: Record<string, unknown> = {};
  const reg = (op: string, ...args: unknown[]) => {
    if (call.op === "") {
      // First terminal-introducing method of this chain: record once. Later
      // chained calls (select/eq/in after insert/update) enrich the same op.
      call.op = op;
      if (op === "insert" || op === "update") call.payload = args[0] as Record<string, unknown>;
      state.ops.push(call);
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
  chain.in = (column: string, values: unknown[]) => {
    call.filters.push([column, values]);
    return chain;
  };
  chain.single = () => Promise.resolve(state.responder(call));
  // Bare `await chain` (delete().eq(), update().eq().eq()) resolves the same way.
  chain.then = (
    onfulfilled: (value: { data: Row | null; error: DbError | null }) => unknown,
    onrejected?: (reason: unknown) => unknown,
  ) => Promise.resolve(state.responder(call)).then(onfulfilled, onrejected);
  return chain;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => ({
    auth: {
      getUser: mock(async () => {
        state.getUserCalls += 1;
        return { data: { user: state.user }, error: state.userError };
      }),
    },
    from: (table: string) => makeChain(table),
    rpc: mock(async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      return { data: null, error: null };
    }),
  })),
}));

// The admin-role check reads user_roles through the service-role client; mocked
// at the boundary so the tests exercise the actions' own guard ordering.
mock.module("@/lib/data/admin-check", () => ({
  checkUserIsAdmin: mock(async (userId: string) => ({
    isAdmin: state.isAdmin,
    isSuperAdmin: false,
    roles: state.isAdmin ? ["admin"] : ["user"],
    userId,
  })),
}));

mock.module("next/cache", () => ({
  revalidatePath: mock((path: string) => {
    state.revalidateCalls.push(path);
  }),
  revalidateTag: mock(),
}));

// cache-invalidation imports "server-only"; mocked so the tag spy is observable
// without pulling the server-only module into the test runtime.
mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock((tag: string) => {
    state.invalidateCalls.push(tag);
  }),
}));

const {
  createCampaign,
  updateCampaign,
  deleteCampaign,
  duplicateCampaign,
  pauseCampaign,
  resumeCampaign,
  refreshEmailDashboard,
} = await import("@/app/actions/campaigns");

const validCreate = { name: "Winter Drive", subject: "Come share a meal", content: "" };

function mutatingOps(): OpCall[] {
  return state.ops.filter((op) => op.op === "insert" || op.op === "update" || op.op === "delete");
}

/** Every guarded export invoked with input that passes validation, so the auth
 *  boundary — not schema validation — is what the assertion observes. */
const guardedActions: Array<[string, () => Promise<unknown>]> = [
  ["createCampaign", () => createCampaign({ ...validCreate })],
  ["updateCampaign", () => updateCampaign({ id: UUID })],
  ["deleteCampaign", () => deleteCampaign(UUID)],
  ["duplicateCampaign", () => duplicateCampaign(UUID)],
  ["pauseCampaign", () => pauseCampaign(UUID)],
  ["resumeCampaign", () => resumeCampaign(UUID)],
  ["refreshEmailDashboard", () => refreshEmailDashboard()],
];

beforeEach(() => {
  resetState();
});

describe("campaigns — envelope (success paths pin the exact ServerActionResult shape)", () => {
  it("createCampaign returns { success: true, data: { id, name, status } } and trims the stored name", async () => {
    state.responder = (call) =>
      call.op === "insert"
        ? { data: { id: "camp-1", name: "Winter Drive", status: "draft", extra: "ignored" }, error: null }
        : { data: null, error: null };

    const result = await createCampaign({ name: "  Winter Drive  ", subject: "  Come share a meal  ", content: "" });

    expect(result).toStrictEqual({ success: true, data: { id: "camp-1", name: "Winter Drive", status: "draft" } });
    expect(mutatingOps()[0].payload).toMatchObject({
      name: "Winter Drive",
      subject: "Come share a meal",
      status: "draft",
      created_by: "admin-1",
    });
    expect(state.rpcCalls[0]).toMatchObject({ fn: "log_audit_event" });
    expect(state.rpcCalls[0].args).toMatchObject({
      p_action: "CREATE",
      p_resource_type: "campaign",
      p_resource_id: "camp-1",
    });
    expect(state.invalidateCalls).toEqual(["admin", "campaigns"]);
    expect(state.revalidateCalls).toEqual(["/admin/email"]);
  });

  it("createCampaign with scheduledAt stores status 'scheduled'", async () => {
    state.responder = (call) =>
      call.op === "insert"
        ? { data: { id: "camp-2", name: "Winter Drive", status: "scheduled" }, error: null }
        : { data: null, error: null };

    const result = await createCampaign({ ...validCreate, scheduledAt: SCHEDULED_AT });

    expect(result).toStrictEqual({ success: true, data: { id: "camp-2", name: "Winter Drive", status: "scheduled" } });
    expect(mutatingOps()[0].payload).toMatchObject({ status: "scheduled", scheduled_at: SCHEDULED_AT });
  });

  it("updateCampaign returns the envelope and writes only provided fields plus updated_at", async () => {
    state.responder = (call) =>
      call.op === "update"
        ? { data: { id: UUID, name: "Renamed", status: "draft" }, error: null }
        : { data: null, error: null };

    const result = await updateCampaign({ id: UUID, name: " Renamed " });

    expect(result).toStrictEqual({ success: true, data: { id: UUID, name: "Renamed", status: "draft" } });
    const payload = mutatingOps()[0].payload as Record<string, unknown>;
    expect(payload.name).toBe("Renamed");
    expect("subject" in payload).toBe(false);
    expect(typeof payload.updated_at).toBe("string");
    expect(Number.isNaN(Date.parse(payload.updated_at as string))).toBe(false);
    expect(state.rpcCalls[0].args).toMatchObject({
      p_action: "UPDATE",
      p_resource_type: "campaign",
      p_resource_id: UUID,
    });
  });

  it("deleteCampaign resolves successVoid() — { success: true, data: undefined } — after deleting a draft", async () => {
    state.responder = (call) =>
      call.op === "select"
        ? { data: { status: "draft", name: "Old drive" }, error: null }
        : { data: null, error: null };

    const result = await deleteCampaign(UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.ops.map((op) => op.op)).toEqual(["select", "delete"]);
    expect(state.rpcCalls[0].args).toMatchObject({
      p_action: "DELETE",
      p_resource_type: "campaign",
      p_resource_id: UUID,
    });
    expect(state.invalidateCalls).toEqual(["admin", "campaigns"]);
    expect(state.revalidateCalls).toEqual(["/admin/email"]);
  });

  it("duplicateCampaign copies the source as '<name> (Copy)' and audits the source id", async () => {
    let nameLookups = 0;
    state.responder = (call) => {
      if (call.op === "select" && call.filters.some(([key]) => key === "id")) {
        return {
          data: { name: "Winter Drive", subject: "S", content: "C", campaign_type: "newsletter", segment_id: null },
          error: null,
        };
      }
      if (call.op === "select" && call.filters.some(([key]) => key === "name")) {
        nameLookups += 1;
        return { data: null, error: null };
      }
      if (call.op === "insert") {
        return { data: { id: "camp-copy", name: "Winter Drive (Copy)", status: "draft" }, error: null };
      }
      return { data: null, error: null };
    };

    const result = await duplicateCampaign(UUID);

    expect(result).toStrictEqual({
      success: true,
      data: { id: "camp-copy", name: "Winter Drive (Copy)", status: "draft" },
    });
    expect(nameLookups).toBe(1);
    const insert = mutatingOps().find((op) => op.op === "insert");
    expect(insert?.payload).toMatchObject({ name: "Winter Drive (Copy)", status: "draft", created_by: "admin-1" });
    expect(state.rpcCalls[0].args).toMatchObject({
      p_action: "DUPLICATE",
      p_metadata: { sourceId: UUID, sourceName: "Winter Drive" },
    });
  });

  it("duplicateCampaign uniquifies a colliding name with an incrementing suffix", async () => {
    let nameLookups = 0;
    state.responder = (call) => {
      if (call.op === "select" && call.filters.some(([key]) => key === "id")) {
        return {
          data: { name: "Winter Drive", subject: "S", content: "C", campaign_type: "newsletter", segment_id: null },
          error: null,
        };
      }
      if (call.op === "select" && call.filters.some(([key]) => key === "name")) {
        nameLookups += 1;
        return nameLookups === 1 ? { data: { id: "existing" }, error: null } : { data: null, error: null };
      }
      if (call.op === "insert") {
        return { data: { id: "camp-copy2", name: "Winter Drive (Copy 2)", status: "draft" }, error: null };
      }
      return { data: null, error: null };
    };

    const result = await duplicateCampaign(UUID);

    expect(result).toStrictEqual({
      success: true,
      data: { id: "camp-copy2", name: "Winter Drive (Copy 2)", status: "draft" },
    });
    expect(nameLookups).toBe(2);
  });

  it("pauseCampaign sets status 'paused' scoped to sending/scheduled and resolves successVoid()", async () => {
    state.responder = (call) =>
      call.op === "update" ? { data: { name: "Winter Drive" }, error: null } : { data: null, error: null };

    const result = await pauseCampaign(UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    const pause = mutatingOps()[0];
    expect(pause.payload).toMatchObject({ status: "paused" });
    expect(pause.filters).toContainEqual(["status", ["sending", "scheduled"]]);
    expect(state.rpcCalls[0].args).toMatchObject({ p_action: "PAUSE", p_resource_type: "campaign" });
  });

  it("resumeCampaign restores 'sending' when nothing is scheduled, 'scheduled' when it is", async () => {
    state.responder = (call) =>
      call.op === "select"
        ? { data: { scheduled_at: null, name: "Winter Drive" }, error: null }
        : { data: null, error: null };
    const unscheduled = await resumeCampaign(UUID);
    expect(unscheduled).toStrictEqual({ success: true, data: undefined });
    expect(mutatingOps()[0].payload).toMatchObject({ status: "sending" });

    resetState();
    state.responder = (call) =>
      call.op === "select"
        ? { data: { scheduled_at: SCHEDULED_AT, name: "Winter Drive" }, error: null }
        : { data: null, error: null };
    const scheduled = await resumeCampaign(UUID);
    expect(scheduled).toStrictEqual({ success: true, data: undefined });
    expect(mutatingOps()[0].payload).toMatchObject({ status: "scheduled" });
    expect(mutatingOps()[0].filters).toContainEqual(["status", "paused"]);
  });

  it("refreshEmailDashboard resolves successVoid(), invalidates admin only, and touches no table", async () => {
    const result = await refreshEmailDashboard();

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.ops).toHaveLength(0);
    expect(state.invalidateCalls).toEqual(["admin"]);
    expect(state.revalidateCalls).toEqual(["/admin/email"]);
    expect(state.rpcCalls).toHaveLength(0);
  });
});

describe("campaigns — validation runs before the auth guard", () => {
  it("createCampaign rejects malformed input with VALIDATION_ERROR without consulting the session", async () => {
    state.user = null;
    const result = await createCampaign({ name: "", subject: "S" } as never);

    expect(result).toStrictEqual({
      success: false,
      error: { message: "Campaign name is required", code: "VALIDATION_ERROR" },
    });
    expect(state.getUserCalls).toBe(0);
  });

  it("updateCampaign rejects a non-uuid id with VALIDATION_ERROR without consulting the session", async () => {
    state.user = null;
    const result = await updateCampaign({ id: "not-a-uuid" });

    expect(result).toStrictEqual({
      success: false,
      error: { message: "Invalid campaign ID", code: "VALIDATION_ERROR" },
    });
    expect(state.getUserCalls).toBe(0);
  });

  it("the id-taking actions reject a bad id with VALIDATION_ERROR before any session check", async () => {
    state.user = null;
    const idGated: Array<[string, () => Promise<unknown>]> = [
      ["deleteCampaign", () => deleteCampaign("nope")],
      ["duplicateCampaign", () => duplicateCampaign("")],
      ["pauseCampaign", () => pauseCampaign("nope")],
      ["resumeCampaign", () => resumeCampaign(undefined as never)],
    ];
    for (const [name, action] of idGated) {
      resetState();
      state.user = null;
      const result = await action();
      expect(result, name).toStrictEqual({
        success: false,
        error: { message: "Invalid campaign ID", code: "VALIDATION_ERROR" },
      });
      expect(state.getUserCalls, `${name} must not reach the guard`).toBe(0);
    }
  });
});

describe("campaigns — auth boundary (unauthenticated -> UNAUTHORIZED; non-admin -> FORBIDDEN)", () => {
  it("rejects every guarded export with UNAUTHORIZED when no user is signed in, before any side effect", async () => {
    for (const [name, action] of guardedActions) {
      resetState();
      state.user = null;
      state.userError = null;

      const result = await action();

      expect(result, name).toStrictEqual({
        success: false,
        error: { message: "You must be logged in", code: "UNAUTHORIZED" },
      });
      expect(state.getUserCalls, `${name} must consult the session`).toBeGreaterThan(0);
      expect(mutatingOps(), `${name} must not write`).toHaveLength(0);
      expect(state.rpcCalls, `${name} must not audit`).toHaveLength(0);
      expect(state.invalidateCalls, `${name} must not invalidate`).toHaveLength(0);
      expect(state.revalidateCalls, `${name} must not revalidate`).toHaveLength(0);
    }
  });

  it("rejects with UNAUTHORIZED when getUser errors, without leaking the supabase error message", async () => {
    for (const [name, action] of guardedActions) {
      resetState();
      state.user = null;
      state.userError = { message: "invalid claim: 'exp' must be a number" };

      const result = await action();

      expect(result, name).toStrictEqual({
        success: false,
        error: { message: "You must be logged in", code: "UNAUTHORIZED" },
      });
    }
  });

  it("rejects every guarded export with FORBIDDEN for an authenticated non-admin, before any side effect", async () => {
    for (const [name, action] of guardedActions) {
      resetState();
      state.user = { id: "regular-1" };
      state.isAdmin = false;

      const result = await action();

      expect(result, name).toStrictEqual({
        success: false,
        error: { message: "Admin access required", code: "FORBIDDEN" },
      });
      expect(state.getUserCalls, `${name} must consult the session`).toBeGreaterThan(0);
      expect(mutatingOps(), `${name} must not write`).toHaveLength(0);
      expect(state.rpcCalls, `${name} must not audit`).toHaveLength(0);
      expect(state.invalidateCalls, `${name} must not invalidate`).toHaveLength(0);
      expect(state.revalidateCalls, `${name} must not revalidate`).toHaveLength(0);
    }
  });

  it("an admin session passes the guard and reaches the data layer (control)", async () => {
    state.responder = (call) =>
      call.op === "update" ? { data: { name: "Winter Drive" }, error: null } : { data: null, error: null };

    const result = await pauseCampaign(UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.getUserCalls).toBe(1);
  });
});

describe("campaigns — error paths (DATABASE_ERROR / NOT_FOUND / state guards)", () => {
  it("createCampaign surfaces a db failure as DATABASE_ERROR with the db message", async () => {
    state.responder = () => ({
      data: null,
      error: { message: "relation newsletters.newsletter_campaigns does not exist" },
    });

    const result = await createCampaign({ ...validCreate });

    expect(result).toStrictEqual({
      success: false,
      error: { message: "relation newsletters.newsletter_campaigns does not exist", code: "DATABASE_ERROR" },
    });
    expect(state.invalidateCalls).toHaveLength(0);
    expect(state.revalidateCalls).toHaveLength(0);
  });

  it("deleteCampaign reports NOT_FOUND when the campaign row is missing", async () => {
    state.responder = () => ({ data: null, error: null });

    const result = await deleteCampaign(UUID);

    expect(result).toStrictEqual({ success: false, error: { message: "Campaign not found", code: "NOT_FOUND" } });
    expect(state.ops.map((op) => op.op)).toEqual(["select"]);
  });

  it("deleteCampaign refuses a campaign that is currently sending", async () => {
    state.responder = (call) =>
      call.op === "select"
        ? { data: { status: "sending", name: "Live drive" }, error: null }
        : { data: null, error: null };

    const result = await deleteCampaign(UUID);

    expect(result).toStrictEqual({
      success: false,
      error: { message: "Cannot delete a campaign that is currently sending", code: "VALIDATION_ERROR" },
    });
    expect(state.ops.map((op) => op.op)).toEqual(["select"]);
  });

  it("duplicateCampaign reports NOT_FOUND when the source is missing", async () => {
    state.responder = () => ({ data: null, error: null });

    const result = await duplicateCampaign(UUID);

    expect(result).toStrictEqual({ success: false, error: { message: "Campaign not found", code: "NOT_FOUND" } });
  });

  it("pauseCampaign surfaces a no-match single() as DATABASE_ERROR", async () => {
    state.responder = () => ({
      data: null,
      error: { message: "JSON object requested, multiple (or no) rows returned" },
    });

    const result = await pauseCampaign(UUID);

    expect(result).toStrictEqual({
      success: false,
      error: { message: "JSON object requested, multiple (or no) rows returned", code: "DATABASE_ERROR" },
    });
  });

  it("a thrown error inside an action is caught as UNKNOWN_ERROR, never a rejection", async () => {
    state.responder = () => {
      throw new Error("network exploded");
    };

    const result = await createCampaign({ ...validCreate });

    expect(result).toStrictEqual({
      success: false,
      error: { message: "Failed to create campaign", code: "UNKNOWN_ERROR" },
    });
  });
});
