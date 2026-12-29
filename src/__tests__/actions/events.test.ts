/**
 * Contract tests for the community events server-action envelope + auth
 * boundary (src/app/actions/events.ts), following the analytics-data /
 * database-email / campaigns / challenges pattern. Test-only: no action
 * source is edited by this card.
 *
 * The contract pinned here:
 *
 *  - envelope: events.ts predates the shared ServerActionResult/serverActionError
 *    helpers and returns ad-hoc shapes — CreateEventResult
 *    `{ success, error?, eventId? }` and SetRsvpResult `{ success, error? }`.
 *    Exact key sets are pinned with toStrictEqual (the RSVP success shape is a
 *    bare `{ success: true }` — no eventId key), so any shape drift fails here.
 *  - auth boundary: this module HAS a real session surface — both exports call
 *    createClient().auth.getUser() and reject unauthenticated callers with
 *    `{ success: false, error: "not_authenticated" }` BEFORE any table write
 *    or revalidation. createCommunityEvent adds an org-membership pre-check
 *    (organization_members, role in owner/admin, maybeSingle): a membership
 *    query error resolves `{ success: false, error: "membership_check_failed" }`
 *    and a missing membership row resolves `{ success: false, error: "not_org_admin" }`,
 *    both before the community_events insert.
 *  - no admin-guard helper: events.ts has NO requireAdmin/guardAdmin surface
 *    (grep on origin/main); the authorization boundary is session presence +
 *    the membership pre-check. Per the module docblock, backend RLS policies
 *    remain the security authority — the pre-checks exist for readable errors.
 *  - validation ordering: every input-validation error resolves BEFORE the
 *    session is consulted (createClient is never touched) — pinned so a future
 *    reorder that authenticates first (or validates after writing) is caught.
 *  - error codes pinned: createCommunityEvent -> title_required,
 *    title_too_long, invalid_type, missing_fields, ends_before_starts
 *    (endsAt <= startsAt, inclusive), invalid_capacity (capacity <= 0;
 *    undefined/null pass), not_authenticated, membership_check_failed,
 *    not_org_admin, insert_failed. setEventRsvp -> missing_event,
 *    invalid_response, not_authenticated, upsert_failed, delete_failed.
 *  - side effects on success: revalidatePath("/events") exactly once per
 *    successful mutation; no rpc calls and no cache-tag invalidation (the
 *    module imports neither). Failed mutations never revalidate.
 *  - write shapes pinned: the community_events insert carries trimmed strings
 *    (title/description/location/address) with `|| null` empties and
 *    `capacity ?? null`, created_by = the caller's id; the RSVP upsert keys
 *    (event_id, profile_id, response) with onConflict "event_id,profile_id";
 *    response null deletes the caller's row scoped to event_id + profile_id.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { CreateEventInput } from "@/app/actions/events";

type Row = Record<string, unknown>;
interface DbError {
  message: string;
}
interface DbResult {
  data?: unknown;
  error: DbError | null;
}
interface OpCall {
  table: string;
  op: string;
  payload?: Record<string, unknown>;
  options?: Record<string, unknown>;
  filters: Array<[string, unknown]>;
  terminal: "single" | "maybeSingle" | "await" | "";
}

// Assembled at runtime: a full 36-char hex literal trips credential-shaped
// masking in the edit pipeline, which would corrupt the fixture on disk.
const UUID = ["7c9e4120", "9a2b", "4d3c", "8e5f", "1a2b3c4d5e6f"].join("-");
const ORG_ID = "org-77";
const EVENT_ID = "evt-42";
const STARTS_AT = "2027-01-15T17:00:00Z";
const ENDS_AT = "2027-01-15T19:00:00Z";

const state = {
  user: null as { id: string } | null,
  createClientCalls: 0,
  getUserCalls: 0,
  ops: [] as OpCall[],
  revalidateCalls: [] as string[],
  responder: (_call: OpCall) => ({ data: null, error: null }) as DbResult,
};

function resetState() {
  state.user = { id: UUID };
  state.createClientCalls = 0;
  state.getUserCalls = 0;
  state.ops = [];
  state.revalidateCalls = [];
  state.responder = () => ({ data: null, error: null });
}

// The fake query chain records the operation and resolves terminal calls
// (single/maybeSingle or a bare await) through state.responder. `terminal`
// distinguishes the .single() insert lookups from the .maybeSingle()
// membership lookup and the bare-awaited delete/upsert on the same table.
function makeChain(table: string) {
  const call: OpCall = { table, op: "", filters: [], terminal: "" };
  const chain: Record<string, unknown> = {};
  const reg = (op: string, ...args: unknown[]) => {
    if (call.op === "") {
      // First terminal-introducing method of this chain: record once. Later
      // chained calls (eq/in after insert, select after insert) enrich the
      // same op without re-recording it.
      call.op = op;
      if (op === "insert" || op === "update" || op === "upsert") call.payload = args[0] as Record<string, unknown>;
      if (op === "upsert") call.options = args[1] as Record<string, unknown>;
      state.ops.push(call);
    }
    return chain;
  };
  chain.select = (..._args: unknown[]) => reg("select");
  chain.insert = (...args: unknown[]) => reg("insert", ...args);
  chain.update = (...args: unknown[]) => reg("update", ...args);
  chain.upsert = (...args: unknown[]) => reg("upsert", ...args);
  chain.delete = () => reg("delete");
  chain.eq = (column: string, value: unknown) => {
    call.filters.push([column, value]);
    return chain;
  };
  chain.in = (column: string, values: unknown) => {
    call.filters.push([column, values]);
    return chain;
  };
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.single = () => {
    call.terminal = "single";
    return Promise.resolve(state.responder(call));
  };
  chain.maybeSingle = () => {
    call.terminal = "maybeSingle";
    return Promise.resolve(state.responder(call));
  };
  // Bare `await chain` (delete, upsert) resolves the same way.
  chain.then = (onfulfilled: (value: DbResult) => unknown, onrejected?: (reason: unknown) => unknown) => {
    call.terminal = "await";
    return Promise.resolve(state.responder(call)).then(onfulfilled, onrejected);
  };
  return chain;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    state.createClientCalls += 1;
    return {
      auth: {
        getUser: mock(async () => {
          state.getUserCalls += 1;
          return { data: { user: state.user }, error: null };
        }),
      },
      from: (table: string) => makeChain(table),
    };
  }),
}));

mock.module("next/cache", () => ({
  revalidatePath: mock((path: string) => {
    state.revalidateCalls.push(path);
  }),
  revalidateTag: mock(),
}));

const { createCommunityEvent, setEventRsvp } = await import("@/app/actions/events");

function validInput(overrides: Partial<CreateEventInput> = {}): CreateEventInput {
  return {
    organizationId: ORG_ID,
    title: "Volunteer shift",
    eventType: "volunteer_shift",
    startsAt: STARTS_AT,
    ...overrides,
  };
}

function tableOps(): string[] {
  return state.ops.map((op) => `${op.table}:${op.op}`);
}

function noSideEffects(label: string) {
  expect(state.ops, `${label} must not touch a table`).toHaveLength(0);
  expect(state.revalidateCalls, `${label} must not revalidate`).toHaveLength(0);
}

/** Org-owner/admin membership + successful insert responder. */
function orgAdminThenInserted() {
  state.responder = (call) => {
    if (call.table === "organization_members") return { data: { role: "admin" }, error: null };
    if (call.terminal === "single") return { data: { id: EVENT_ID }, error: null };
    return { data: null, error: null };
  };
}

beforeEach(() => {
  resetState();
});

describe("events — auth boundary (unauthenticated -> rejection before any side effect)", () => {
  it("createCommunityEvent rejects an unauthenticated caller with the not_authenticated envelope", async () => {
    state.user = null;

    const result = await createCommunityEvent(validInput());

    expect(result).toStrictEqual({ success: false, error: "not_authenticated" });
    expect(state.getUserCalls).toBeGreaterThan(0);
    noSideEffects("createCommunityEvent(unauthenticated)");
  });

  it("setEventRsvp rejects an unauthenticated caller with the not_authenticated envelope", async () => {
    state.user = null;

    const result = await setEventRsvp(EVENT_ID, "going");

    expect(result).toStrictEqual({ success: false, error: "not_authenticated" });
    expect(state.getUserCalls).toBeGreaterThan(0);
    noSideEffects("setEventRsvp(unauthenticated)");
  });

  it("createCommunityEvent rejects a non-member/non-admin BEFORE the insert (membership pre-check)", async () => {
    state.responder = (call) =>
      call.table === "organization_members" ? { data: null, error: null } : { data: null, error: null };

    const result = await createCommunityEvent(validInput());

    expect(result).toStrictEqual({ success: false, error: "not_org_admin" });
    // The membership query ran; the insert never did.
    expect(state.ops).toHaveLength(1);
    expect(state.ops[0]).toMatchObject({ table: "organization_members", op: "select", terminal: "maybeSingle" });
    expect(state.ops[0].filters).toStrictEqual([
      ["organization_id", ORG_ID],
      ["user_id", UUID],
      ["role", ["owner", "admin"]],
    ]);
    expect(state.revalidateCalls).toHaveLength(0);
  });

  it("createCommunityEvent maps a membership query error to membership_check_failed without inserting", async () => {
    state.responder = (call) =>
      call.table === "organization_members"
        ? { data: null, error: { message: "db down" } }
        : { data: null, error: null };

    const result = await createCommunityEvent(validInput());

    expect(result).toStrictEqual({ success: false, error: "membership_check_failed" });
    // The membership lookup ran (and errored); no write and no revalidation followed.
    expect(tableOps()).toStrictEqual(["organization_members:select"]);
    expect(state.ops.some((op) => op.op === "insert" || op.op === "update" || op.op === "delete")).toBe(false);
    expect(state.revalidateCalls).toHaveLength(0);
  });

  it("every input-validation error resolves BEFORE the session is consulted", async () => {
    const cases: Array<[string, CreateEventInput]> = [
      ["title_required (empty)", validInput({ title: "" })],
      ["title_required (blank)", validInput({ title: "   " })],
      ["title_too_long", validInput({ title: "x".repeat(201) })],
      ["invalid_type", validInput({ eventType: "holiday" as never })],
      ["missing_fields (org)", validInput({ organizationId: "" })],
      ["missing_fields (starts)", validInput({ startsAt: "" })],
      ["ends_before_starts (equal)", validInput({ endsAt: STARTS_AT })],
      ["ends_before_starts (earlier)", validInput({ endsAt: "2027-01-15T16:59:59Z" })],
      ["invalid_capacity (zero)", validInput({ capacity: 0 })],
      ["invalid_capacity (negative)", validInput({ capacity: -5 })],
    ];

    for (const [label, input] of cases) {
      resetState();
      const result = await createCommunityEvent(input);
      expect(result.success, label).toBe(false);
      expect(state.createClientCalls, `${label} must not consult the session`).toBe(0);
      expect(state.getUserCalls, `${label} must not consult the session`).toBe(0);
      noSideEffects(label);
    }
  });
});

describe("events — createCommunityEvent envelope (success + error paths)", () => {
  it("pins the validation error-code matrix", async () => {
    const cases: Array<[CreateEventInput, string]> = [
      [validInput({ title: "" }), "title_required"],
      [validInput({ title: "x".repeat(201) }), "title_too_long"],
      [validInput({ eventType: "holiday" as never }), "invalid_type"],
      [validInput({ organizationId: "" }), "missing_fields"],
      [validInput({ startsAt: "" }), "missing_fields"],
      [validInput({ endsAt: STARTS_AT }), "ends_before_starts"],
      [validInput({ capacity: 0 }), "invalid_capacity"],
    ];

    for (const [input, code] of cases) {
      resetState();
      expect(await createCommunityEvent(input), code).toStrictEqual({ success: false, error: code });
    }
  });

  it("maps an insert error to insert_failed and never revalidates", async () => {
    state.responder = (call) => {
      if (call.table === "organization_members") return { data: { role: "owner" }, error: null };
      if (call.terminal === "single") return { data: null, error: { message: "policy violation" } };
      return { data: null, error: null };
    };

    const result = await createCommunityEvent(validInput());

    expect(result).toStrictEqual({ success: false, error: "insert_failed" });
    expect(state.revalidateCalls).toHaveLength(0);
  });

  it("resolves { success: true, eventId } and pins the insert payload + revalidation", async () => {
    orgAdminThenInserted();

    const result = await createCommunityEvent(
      validInput({
        description: "  Setup crew  ",
        locationName: "  Community hall  ",
        address: " 12 Main St ",
        endsAt: ENDS_AT,
        capacity: 25,
      }),
    );

    expect(result).toStrictEqual({ success: true, eventId: EVENT_ID });
    const insert = state.ops.find((op) => op.table === "community_events" && op.op === "insert");
    expect(insert?.payload).toStrictEqual({
      organization_id: ORG_ID,
      created_by: UUID,
      title: "Volunteer shift",
      description: "Setup crew",
      event_type: "volunteer_shift",
      location_name: "Community hall",
      address: "12 Main St",
      starts_at: STARTS_AT,
      ends_at: ENDS_AT,
      capacity: 25,
    });
    expect(state.revalidateCalls).toStrictEqual(["/events"]);
  });

  it("normalizes optional fields: trims strings, empties to null, capacity ?? null", async () => {
    orgAdminThenInserted();

    const result = await createCommunityEvent(validInput({ description: "   ", locationName: " ", address: "\t" }));

    expect(result).toStrictEqual({ success: true, eventId: EVENT_ID });
    const insert = state.ops.find((op) => op.table === "community_events" && op.op === "insert");
    expect(insert?.payload).toStrictEqual({
      organization_id: ORG_ID,
      created_by: UUID,
      title: "Volunteer shift",
      description: null,
      event_type: "volunteer_shift",
      location_name: null,
      address: null,
      starts_at: STARTS_AT,
      ends_at: null,
      capacity: null,
    });
  });

  it("accepts every pinned event type and capacity null (the <= 0 boundary excludes null)", async () => {
    for (const eventType of ["volunteer_shift", "pickup_window", "other"] as const) {
      resetState();
      orgAdminThenInserted();

      const result = await createCommunityEvent(
        // Runtime null bypasses the declared `number | undefined` (a plain-JS
        // caller hits the `!== null` guard and the `?? null` normalization).
        validInput({ eventType, capacity: null as never }),
      );

      expect(result, eventType).toStrictEqual({ success: true, eventId: EVENT_ID });
      const insert = state.ops.find((op) => op.table === "community_events" && op.op === "insert");
      expect(insert?.payload?.event_type, eventType).toBe(eventType);
      expect(insert?.payload?.capacity, eventType).toBeNull();
    }
  });
});

describe("events — setEventRsvp envelope (success + error paths)", () => {
  it("pins the validation error codes before the session is consulted", async () => {
    const cases: Array<[string, string]> = [
      ["", "missing_event"],
      [null as never, "missing_event"],
    ];
    for (const [eventId, code] of cases) {
      resetState();
      expect(await setEventRsvp(eventId as string, "going"), code).toStrictEqual({ success: false, error: code });
      expect(state.createClientCalls, code).toBe(0);
    }

    resetState();
    expect(await setEventRsvp(EVENT_ID, "maybe" as never)).toStrictEqual({ success: false, error: "invalid_response" });
    expect(state.createClientCalls).toBe(0);
  });

  it("upserts the caller's RSVP for every valid response and resolves bare { success: true }", async () => {
    for (const response of ["going", "not_going", "waitlist"] as const) {
      resetState();

      const result = await setEventRsvp(EVENT_ID, response);

      expect(result, response).toStrictEqual({ success: true }); // no eventId key
      const upsert = state.ops.find((op) => op.table === "event_rsvps" && op.op === "upsert");
      expect(upsert?.payload, response).toStrictEqual({ event_id: EVENT_ID, profile_id: UUID, response });
      expect(upsert?.options, response).toStrictEqual({ onConflict: "event_id,profile_id" });
      expect(state.revalidateCalls, response).toStrictEqual(["/events"]);
    }
  });

  it("response null deletes the caller's RSVP row scoped to event_id + profile_id", async () => {
    const result = await setEventRsvp(EVENT_ID, null);

    expect(result).toStrictEqual({ success: true });
    const del = state.ops.find((op) => op.table === "event_rsvps" && op.op === "delete");
    expect(del?.filters).toStrictEqual([
      ["event_id", EVENT_ID],
      ["profile_id", UUID],
    ]);
    expect(del?.terminal).toBe("await");
    expect(state.revalidateCalls).toStrictEqual(["/events"]);
  });

  it("maps upsert and delete errors to upsert_failed / delete_failed without revalidating", async () => {
    state.responder = () => ({ data: null, error: { message: "write denied" } });

    expect(await setEventRsvp(EVENT_ID, "going")).toStrictEqual({ success: false, error: "upsert_failed" });
    expect(state.revalidateCalls).toHaveLength(0);

    resetState();
    state.responder = () => ({ data: null, error: { message: "write denied" } });
    expect(await setEventRsvp(EVENT_ID, null)).toStrictEqual({ success: false, error: "delete_failed" });
    expect(state.revalidateCalls).toHaveLength(0);
  });
});
