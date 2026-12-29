/**
 * Contract tests for the CRM server-action envelope + auth boundary
 * (src/app/actions/crm.ts), following the campaigns / analytics-data pattern.
 * Test-only: this card edits no action source.
 *
 * The contract pinned here:
 *
 *  - envelope: every export resolves (never throws) a ServerActionResult —
 *    success is `{ success: true, data }` (void actions carry `data: undefined`
 *    via successVoid), failure is `{ success: false, error: { message, code } }`
 *    built by serverActionError. Shapes are asserted with toStrictEqual so the
 *    exact key sets are pinned.
 *
 *  - auth boundary (NOTE: structurally different from campaigns.ts): the guard
 *    is guardAdmin() from @/lib/data/admin-check. When the guard rejects,
 *    requireAdminSession() THROWS the guard error and each action's catch
 *    converts it to a generic UNKNOWN_ERROR ("Failed to <action>") — the
 *    guard's own "Not authenticated" / "Admin access required" messages are
 *    never leaked. The UNAUTHORIZED "You must be logged in" branch fires only
 *    when the guard passes but the session client's getUser() then finds no
 *    user (defensive double-check / session race). Rejections happen before
 *    any DB write, audit rpc, cache invalidation, or revalidation.
 *
 *  - ordering: nine exports validate input BEFORE the guard (malformed input
 *    yields VALIDATION_ERROR without consulting the guard);
 *    assignTagToCustomer and removeTagFromCustomer run the guard FIRST, then
 *    validate. Pinned below.
 *
 *  - side effects on success: audit rpc (log_audit_event) with the per-action
 *    verb — addCustomerNote, assignTagToCustomer, and removeTagFromCustomer do
 *    NOT audit — invalidateTag with CRM_CACHE_TAGS values pinned as literals,
 *    and revalidatePath("/admin/crm"). deleteTag's assignment-delete error is
 *    unchecked; addCustomerNote's last-interaction update is unchecked;
 *    assignTag treats a 23505 duplicate as success, createTag maps 23505 to
 *    CONFLICT; import short-circuits with imported: 0 and no side effects when
 *    no profiles qualify.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

type Row = Record<string, unknown>;
type ResponderData = Row | Row[] | null;
interface DbError {
  message: string;
  code?: string;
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
type GuardState = { ok: true; adminId: string } | { ok: false; error: string };

// Assembled at runtime: full 36-char UUID literals trip credential-shaped
// masking in the edit pipeline, which would corrupt the fixtures on disk.
const seg = (...parts: string[]) => parts.join("-");
const UUID = seg("3f2b6d8a", "1c4e", "4f5a", "9b0d", "1e2f3a4b5c6d");
const TAG_UUID = seg("7a1c9e2b", "5d3f", "4b8a", "a6c4", "2f9e8d7c6b5a");
const NOTE_UUID = seg("b4e7f1a9", "8c2d", "4e6b", "9f3a", "5d8c7b6a5e4f");

const state = {
  user: null as { id: string } | null,
  userError: null as { message: string } | null,
  guard: { ok: true, adminId: "admin-1" } as GuardState,
  guardCalls: 0,
  getUserCalls: 0,
  ops: [] as OpCall[],
  rpcCalls: [] as RpcCall[],
  invalidateCalls: [] as string[],
  revalidateCalls: [] as string[],
  responder: (_call: OpCall) => ({ data: null, error: null }) as { data: ResponderData; error: DbError | null },
};

function resetState() {
  state.user = { id: "admin-1" };
  state.userError = null;
  state.guard = { ok: true, adminId: "admin-1" };
  state.guardCalls = 0;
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
      // chained calls (select/eq after insert/update) enrich the same op.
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
  chain.not = (column: string, op: string, value: unknown) => {
    call.filters.push([`not.${op}`, [column, value]]);
    return chain;
  };
  chain.single = () => Promise.resolve(state.responder(call));
  // Bare `await chain` (delete().eq(), update().eq(), insert()) resolves the same way.
  chain.then = (
    onfulfilled: (value: { data: ResponderData; error: DbError | null }) => unknown,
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

// The admin guard is mocked at its module boundary: the tests pin how crm.ts
// REACTS to each guard outcome, not admin-check's internals.
mock.module("@/lib/data/admin-check", () => ({
  guardAdmin: mock(async () => {
    state.guardCalls += 1;
    return state.guard;
  }),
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
  importProfilesAsCRMCustomers,
  updateCustomerLifecycle,
  updateEngagementScore,
  archiveCustomer,
  restoreCustomer,
  addCustomerNote,
  deleteCustomerNote,
  assignTagToCustomer,
  removeTagFromCustomer,
  createTag,
  deleteTag,
} = await import("@/app/actions/crm");

function mutatingOps(): OpCall[] {
  return state.ops.filter((op) => op.op === "insert" || op.op === "update" || op.op === "delete");
}

/** Every export invoked with input that passes validation, paired with the
 *  generic UNKNOWN_ERROR message its catch block produces. */
const guardedActions: Array<[string, string, () => Promise<unknown>]> = [
  ["importProfilesAsCRMCustomers", "Failed to import customers", () => importProfilesAsCRMCustomers()],
  ["updateCustomerLifecycle", "Failed to update lifecycle", () => updateCustomerLifecycle(UUID, "champion")],
  ["updateEngagementScore", "Failed to update engagement score", () => updateEngagementScore(UUID, 80)],
  ["archiveCustomer", "Failed to archive customer", () => archiveCustomer(UUID, "consolidated")],
  ["restoreCustomer", "Failed to restore customer", () => restoreCustomer(UUID)],
  ["addCustomerNote", "Failed to add note", () => addCustomerNote(UUID, "Called about pickup", "call")],
  ["deleteCustomerNote", "Failed to delete note", () => deleteCustomerNote(NOTE_UUID)],
  ["assignTagToCustomer", "Failed to assign tag", () => assignTagToCustomer(UUID, TAG_UUID)],
  ["removeTagFromCustomer", "Failed to remove tag", () => removeTagFromCustomer(UUID, TAG_UUID)],
  ["createTag", "Failed to create tag", () => createTag("VIP", "#1A2B3C")],
  ["deleteTag", "Failed to delete tag", () => deleteTag(TAG_UUID)],
];

beforeEach(() => {
  resetState();
});

describe("crm — envelope (success paths pin the exact ServerActionResult shape)", () => {
  it("importProfilesAsCRMCustomers returns { imported: N }, inserts active leads, audits the bulk import", async () => {
    state.responder = (call) =>
      call.table === "profiles" && call.op === "select"
        ? { data: [{ id: "prof-1" }, { id: "prof-2" }], error: null }
        : { data: null, error: null };

    const result = await importProfilesAsCRMCustomers();

    expect(result).toStrictEqual({ success: true, data: { imported: 2 } });
    const insert = mutatingOps().find((op) => op.op === "insert");
    expect(insert?.table).toBe("crm_customers");
    expect(insert?.payload as unknown).toStrictEqual([
      { profile_id: "prof-1", status: "active", lifecycle_stage: "lead", engagement_score: 50, churn_risk_score: 0 },
      { profile_id: "prof-2", status: "active", lifecycle_stage: "lead", engagement_score: 50, churn_risk_score: 0 },
    ]);
    expect(state.rpcCalls[0]).toMatchObject({ fn: "log_audit_event" });
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "IMPORT_CUSTOMERS",
      p_resource_type: "crm_customers",
      p_resource_id: "bulk",
      p_metadata: { count: 2 },
    });
    expect(state.invalidateCalls).toStrictEqual(["crm-customers"]);
    expect(state.revalidateCalls).toStrictEqual(["/admin/crm"]);
  });

  it("importProfilesAsCRMCustomers short-circuits with imported: 0 and no side effects when nothing qualifies", async () => {
    state.responder = (call) =>
      call.table === "profiles" && call.op === "select" ? { data: [], error: null } : { data: null, error: null };

    const result = await importProfilesAsCRMCustomers();

    expect(result).toStrictEqual({ success: true, data: { imported: 0 } });
    expect(mutatingOps()).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateCalls).toHaveLength(0);
    expect(state.revalidateCalls).toHaveLength(0);
  });

  it("updateCustomerLifecycle resolves successVoid(), writes the stage, audits, invalidates both tags", async () => {
    const result = await updateCustomerLifecycle(UUID, "champion");

    expect(result).toStrictEqual({ success: true, data: undefined });
    const update = mutatingOps()[0];
    expect(update.table).toBe("crm_customers");
    expect(update.payload).toMatchObject({ lifecycle_stage: "champion" });
    expect(typeof (update.payload as Record<string, unknown>).updated_at).toBe("string");
    expect(Number.isNaN(Date.parse(String((update.payload as Record<string, unknown>).updated_at)))).toBe(false);
    expect(update.filters).toStrictEqual([["id", UUID]]);
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "UPDATE_LIFECYCLE",
      p_resource_type: "crm_customer",
      p_resource_id: UUID,
      p_metadata: { newStage: "champion" },
    });
    expect(state.invalidateCalls).toStrictEqual(["crm-customers", `crm-customer-${UUID}`]);
    expect(state.revalidateCalls).toStrictEqual(["/admin/crm"]);
  });

  it("updateEngagementScore resolves successVoid() and stores the validated score", async () => {
    const result = await updateEngagementScore(UUID, 80);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(mutatingOps()[0].payload).toMatchObject({ engagement_score: 80 });
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "UPDATE_ENGAGEMENT",
      p_resource_type: "crm_customer",
      p_resource_id: UUID,
      p_metadata: { newScore: 80 },
    });
    expect(state.invalidateCalls).toStrictEqual(["crm-customers", `crm-customer-${UUID}`]);
  });

  it("archiveCustomer flags the row, stores the reason, audits it, invalidates the list tag only", async () => {
    const result = await archiveCustomer(UUID, "consolidated");

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(mutatingOps()[0].payload).toMatchObject({ is_archived: true, archived_reason: "consolidated" });
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "ARCHIVE",
      p_resource_type: "crm_customer",
      p_resource_id: UUID,
      p_metadata: { reason: "consolidated" },
    });
    expect(state.invalidateCalls).toStrictEqual(["crm-customers"]);
  });

  it("archiveCustomer without a reason stores null and audits the placeholder", async () => {
    await archiveCustomer(UUID);

    expect(mutatingOps()[0].payload).toMatchObject({ is_archived: true, archived_reason: null });
    expect(state.rpcCalls[0].args).toMatchObject({ p_metadata: { reason: "No reason provided" } });
  });

  it("restoreCustomer clears the archive flags and audits the restore", async () => {
    const result = await restoreCustomer(UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(mutatingOps()[0].payload).toMatchObject({ is_archived: false, archived_at: null, archived_reason: null });
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "RESTORE",
      p_resource_type: "crm_customer",
      p_resource_id: UUID,
      p_metadata: {},
    });
    expect(state.invalidateCalls).toStrictEqual(["crm-customers", `crm-customer-${UUID}`]);
  });

  it("addCustomerNote inserts the note attributed to the guard's adminId, touches last_interaction, does not audit", async () => {
    const result = await addCustomerNote(UUID, "Called about pickup", "call");

    expect(result).toStrictEqual({ success: true, data: undefined });
    const insert = mutatingOps().find((op) => op.op === "insert");
    expect(insert?.table).toBe("crm_customer_notes");
    expect(insert?.payload).toStrictEqual({
      customer_id: UUID,
      admin_id: "admin-1",
      content: "Called about pickup",
      note_text: "Called about pickup",
      note_type: "call",
    });
    const touch = mutatingOps().find((op) => op.op === "update");
    expect(touch?.table).toBe("crm_customers");
    expect(typeof (touch?.payload as Record<string, unknown>).last_interaction_at).toBe("string");
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateCalls).toStrictEqual([`crm-customer-notes-${UUID}`, `crm-customer-${UUID}`]);

    resetState();
    await addCustomerNote(UUID, "Second note");
    expect(mutatingOps().find((op) => op.op === "insert")?.payload).toMatchObject({ note_type: "general" });
  });

  it("deleteCustomerNote looks up the owning customer, deletes, audits, invalidates that customer's tags", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { customer_id: UUID }, error: null } : { data: null, error: null };

    const result = await deleteCustomerNote(NOTE_UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toStrictEqual([
      "crm_customer_notes:select",
      "crm_customer_notes:delete",
    ]);
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "DELETE_NOTE",
      p_resource_type: "crm_customer_note",
      p_resource_id: NOTE_UUID,
      p_metadata: {},
    });
    expect(state.invalidateCalls).toStrictEqual([`crm-customer-notes-${UUID}`, `crm-customer-${UUID}`]);
  });

  it("deleteCustomerNote still succeeds when the note row is gone, skipping the conditional invalidation", async () => {
    state.responder = () => ({ data: null, error: null });

    const result = await deleteCustomerNote(NOTE_UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.invalidateCalls).toStrictEqual([]);
    expect(state.revalidateCalls).toStrictEqual(["/admin/crm"]);
  });

  it("assignTagToCustomer inserts the assignment, does not audit, invalidates the customer tag", async () => {
    const result = await assignTagToCustomer(UUID, TAG_UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    const insert = mutatingOps()[0];
    expect(insert.table).toBe("crm_customer_tag_assignments");
    expect(insert.payload).toStrictEqual({ customer_id: UUID, tag_id: TAG_UUID });
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateCalls).toStrictEqual([`crm-customer-${UUID}`]);
  });

  it("assignTagToCustomer treats a duplicate assignment (23505) as success", async () => {
    state.responder = () => ({
      data: null,
      error: { message: "duplicate key value violates unique constraint", code: "23505" },
    });

    const result = await assignTagToCustomer(UUID, TAG_UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.invalidateCalls).toStrictEqual([]);
    expect(state.revalidateCalls).toStrictEqual([]);
  });

  it("removeTagFromCustomer deletes the assignment scoped to both ids and invalidates the customer tag", async () => {
    const result = await removeTagFromCustomer(UUID, TAG_UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    const del = mutatingOps()[0];
    expect(del.table).toBe("crm_customer_tag_assignments");
    expect(del.filters).toStrictEqual([
      ["customer_id", UUID],
      ["tag_id", TAG_UUID],
    ]);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateCalls).toStrictEqual([`crm-customer-${UUID}`]);
  });

  it("createTag returns the new tagId, stores a null description, audits the create", async () => {
    state.responder = (call) =>
      call.op === "insert" ? { data: { id: "tag-9" }, error: null } : { data: null, error: null };

    const result = await createTag("VIP", "#1A2B3C");

    expect(result).toStrictEqual({ success: true, data: { tagId: "tag-9" } });
    expect(mutatingOps()[0].payload).toStrictEqual({ name: "VIP", color: "#1A2B3C", description: null });
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "CREATE",
      p_resource_type: "crm_tag",
      p_resource_id: "tag-9",
      p_metadata: { name: "VIP" },
    });
    expect(state.invalidateCalls).toStrictEqual(["crm-tags"]);
  });

  it("createTag maps a unique-violation (23505) to CONFLICT", async () => {
    state.responder = () => ({
      data: null,
      error: { message: "duplicate key value violates unique constraint", code: "23505" },
    });

    const result = await createTag("VIP", "#1A2B3C");

    expect(result).toStrictEqual({
      success: false,
      error: { message: "A tag with this name already exists", code: "CONFLICT" },
    });
  });

  it("deleteTag clears assignments, deletes the tag, audits, invalidates tag + customer lists", async () => {
    const result = await deleteTag(TAG_UUID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toStrictEqual([
      "crm_customer_tag_assignments:delete",
      "crm_customer_tags:delete",
    ]);
    expect(state.rpcCalls[0].args).toStrictEqual({
      p_user_id: "admin-1",
      p_action: "DELETE",
      p_resource_type: "crm_tag",
      p_resource_id: TAG_UUID,
      p_metadata: {},
    });
    expect(state.invalidateCalls).toStrictEqual(["crm-tags", "crm-customers"]);
  });
});

describe("crm — validation runs before the guard (nine exports)", () => {
  const validateFirst: Array<[string, string, () => Promise<unknown>]> = [
    ["updateCustomerLifecycle (bad id)", "Invalid customer ID", () => updateCustomerLifecycle("nope", "champion")],
    [
      "updateCustomerLifecycle (bad stage)",
      "Invalid lifecycle stage",
      () => updateCustomerLifecycle(UUID, "zombie" as unknown as Parameters<typeof updateCustomerLifecycle>[1]),
    ],
    ["updateEngagementScore", "Invalid customer ID", () => updateEngagementScore("nope", 80)],
    ["archiveCustomer", "Invalid customer ID", () => archiveCustomer("nope")],
    ["restoreCustomer", "Invalid customer ID", () => restoreCustomer("nope")],
    ["addCustomerNote (bad id)", "Invalid customer ID", () => addCustomerNote("nope", "hello")],
    ["addCustomerNote (empty content)", "Note content is required", () => addCustomerNote(UUID, "")],
    ["deleteCustomerNote", "Invalid note ID", () => deleteCustomerNote("nope")],
    ["createTag (empty name)", "Tag name is required", () => createTag("", "#1A2B3C")],
    ["createTag (bad color)", "Invalid color format", () => createTag("VIP", "red")],
    ["deleteTag", "Invalid tag ID", () => deleteTag("nope")],
  ];

  it("rejects malformed input with VALIDATION_ERROR without consulting the guard", async () => {
    for (const [name, message, action] of validateFirst) {
      resetState();
      state.guard = { ok: false, error: "Not authenticated" };
      state.user = null;

      const result = await action();

      expect(result, name).toStrictEqual({ success: false, error: { message, code: "VALIDATION_ERROR" } });
      expect(state.guardCalls, `${name} must not reach the guard`).toBe(0);
      expect(state.getUserCalls, `${name} must not reach the session`).toBe(0);
    }
  });

  it("assignTagToCustomer and removeTagFromCustomer run the guard BEFORE validation", async () => {
    state.guard = { ok: false, error: "Admin access required" };
    state.user = { id: "regular-1" };

    const r1 = await assignTagToCustomer("nope", TAG_UUID);
    expect(r1).toStrictEqual({ success: false, error: { message: "Failed to assign tag", code: "UNKNOWN_ERROR" } });
    const r2 = await removeTagFromCustomer(UUID, "nope");
    expect(r2).toStrictEqual({ success: false, error: { message: "Failed to remove tag", code: "UNKNOWN_ERROR" } });
    expect(state.ops).toHaveLength(0);

    // With the guard passing, bad ids still validate before any write.
    resetState();
    const r3 = await assignTagToCustomer("nope", TAG_UUID);
    expect(r3).toStrictEqual({ success: false, error: { message: "Invalid customer ID", code: "VALIDATION_ERROR" } });
    const r4 = await removeTagFromCustomer(UUID, "nope");
    expect(r4).toStrictEqual({ success: false, error: { message: "Invalid tag ID", code: "VALIDATION_ERROR" } });
    expect(state.ops).toHaveLength(0);
  });
});

describe("crm — auth boundary (guard reject -> UNKNOWN_ERROR; guard ok + no session user -> UNAUTHORIZED)", () => {
  it("rejects every export with generic UNKNOWN_ERROR when the admin guard rejects, leaking no guard message", async () => {
    for (const [name, unknownMsg, action] of guardedActions) {
      for (const guardError of ["Not authenticated", "Admin access required"]) {
        resetState();
        state.guard = { ok: false, error: guardError };
        state.user = guardError === "Not authenticated" ? null : { id: "regular-1" };

        const result = await action();

        expect(result, name).toStrictEqual({
          success: false,
          error: { message: unknownMsg, code: "UNKNOWN_ERROR" },
        });
        expect(state.guardCalls, `${name} must consult the guard`).toBeGreaterThan(0);
        expect(state.getUserCalls, `${name} must not build a session client after guard rejection`).toBe(0);
        expect(mutatingOps(), `${name} must not write`).toHaveLength(0);
        expect(state.rpcCalls, `${name} must not audit`).toHaveLength(0);
        expect(state.invalidateCalls, `${name} must not invalidate`).toHaveLength(0);
        expect(state.revalidateCalls, `${name} must not revalidate`).toHaveLength(0);
      }
    }
  });

  it("rejects every export with UNAUTHORIZED when the guard passes but the session finds no user", async () => {
    for (const [name, , action] of guardedActions) {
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

  it("rejects with UNAUTHORIZED when the session getUser errors, without leaking the supabase error", async () => {
    for (const [name, , action] of guardedActions) {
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

  it("an admin session passes the guard and reaches the data layer (control)", async () => {
    const result = await updateCustomerLifecycle(UUID, "champion");

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.guardCalls).toBe(1);
    expect(state.getUserCalls).toBe(1);
    expect(mutatingOps().length).toBeGreaterThan(0);
  });
});

describe("crm — error paths (every export resolves, never rejects)", () => {
  it("surfaces a db failure as DATABASE_ERROR with the db message", async () => {
    for (const [name, , action] of guardedActions) {
      resetState();
      state.responder = () => ({ data: null, error: { message: "db down" } });

      const result = await action();

      expect(result, name).toStrictEqual({
        success: false,
        error: { message: "db down", code: "DATABASE_ERROR" },
      });
    }
  });

  it("catches a thrown error as generic UNKNOWN_ERROR, never a rejection", async () => {
    for (const [name, unknownMsg, action] of guardedActions) {
      resetState();
      state.responder = () => {
        throw new Error("network exploded");
      };

      const result = await action();

      expect(result, name).toStrictEqual({
        success: false,
        error: { message: unknownMsg, code: "UNKNOWN_ERROR" },
      });
    }
  });
});
