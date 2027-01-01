/**
 * api-v1-privacy — handler wiring (t_d7ca8c7b).
 *
 * The DB contract (supabase/tests/dsar_access_contract.sql) pins the RPC
 * semantics; these pin the handler: intake rides request_dsar_access with
 * channel web_form and the caller's JWT userId (never a body field), every
 * read is scoped to the caller's profile_id, and the export path 404s until
 * the nightly queue has produced one. The stub supabase client resolves each
 * chain in place — no network.
 */

import { assertEquals, assertRejects, assertThrows } from "@std/assert";

import { type HandlerContext } from "../_shared/api-handler.ts";
import { AuthenticationError, DatabaseError, NotFoundError } from "../_shared/errors.ts";
import { handleGet, handlePost } from "../api-v1-privacy/lib/handlers.ts";
import { dsarRequestSchema } from "../api-v1-privacy/lib/schemas.ts";

const USER_ID = "user-00000000-0000-0000-0000-000000000001";

interface EqCall {
  col: string;
  val: unknown;
}

interface RpcCall {
  name: string;
  args: Record<string, unknown>;
}

function makeClient(opts: {
  rpcData?: unknown;
  rpcError?: unknown;
  rows?: unknown[];
  exportRow?: unknown;
  listError?: unknown;
  singleError?: unknown;
  maybeSingleError?: unknown;
} = {}) {
  const record = {
    eqCalls: [] as EqCall[],
    rpc: [] as RpcCall[],
    fromTables: [] as string[],
  };

  const builder = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      record.eqCalls.push({ col, val });
      return builder;
    },
    order: () => builder,
    limit: () => builder,
    single: () =>
      Promise.resolve({
        data: opts.rows?.[0] ?? null,
        error: opts.singleError ?? opts.rpcError ?? null,
      }),
    maybeSingle: () =>
      Promise.resolve({
        data: opts.exportRow ?? null,
        error: opts.maybeSingleError ?? null,
      }),
    then: (
      resolve: (r: { data: unknown; error: unknown }) => void,
    ) => {
      resolve({ data: opts.rows ?? [], error: opts.listError ?? opts.rpcError ?? null });
    },
  };

  const client = {
    rpc: (name: string, args: Record<string, unknown>) => {
      record.rpc.push({ name, args });
      return Promise.resolve({ data: opts.rpcData ?? null, error: opts.rpcError ?? null });
    },
    from: (table: string) => {
      record.fromTables.push(table);
      if (table === "privacy_dsar_requests" || table === "privacy_dsar_exports") {
        return builder;
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };

  return { client, record };
}

function makeCtx(
  client: unknown,
  opts: { userId?: string | null; body?: unknown; query?: Record<string, unknown> } = {},
): HandlerContext {
  return {
    userId: opts.userId === undefined ? USER_ID : opts.userId,
    supabase: {},
    rpcClient: client,
    corsHeaders: {},
    request: new Request("http://localhost/api-v1-privacy"),
    ctx: {},
    body: opts.body ?? {},
    query: opts.query ?? {},
    params: {},
    headers: new Headers(),
    idempotencyKey: null,
  } as unknown as HandlerContext;
}

Deno.test("POST queues the caller's own DSAR via web_form with the JWT userId", async () => {
  const { client, record } = makeClient({
    rpcData: "req-1",
    rows: [
      {
        id: "req-1",
        status: "identity_verified",
        channel: "web_form",
        received_at: "2026-12-22T00:00:00Z",
        due_at: "2027-01-21T00:00:00Z",
        completed_at: null,
      },
    ],
  });

  const res = await handlePost(makeCtx(client, { body: { notes: "please" } }));
  assertEquals(res.status, 200);

  assertEquals(record.rpc.length, 1);
  assertEquals(record.rpc[0].name, "request_dsar_access");
  assertEquals(record.rpc[0].args.p_profile_id, USER_ID);
  assertEquals(record.rpc[0].args.p_channel, "web_form");
  assertEquals(record.rpc[0].args.p_notes, "please");

  // The read-back must be scoped to the caller's profile.
  assertEquals(
    record.eqCalls.some((e) => e.col === "profile_id" && e.val === USER_ID),
    true,
  );
});

Deno.test("POST never takes a profile_id from the body", async () => {
  const { client, record } = makeClient({ rpcData: "req-1", rows: [{}] });
  await handlePost(
    makeCtx(client, { body: { profile_id: "someone-else", notes: null } }),
  );
  assertEquals(record.rpc[0].args.p_profile_id, USER_ID);
});

Deno.test("anonymous POST throws AuthenticationError before any RPC", async () => {
  const { client, record } = makeClient();
  await assertRejects(
    () => handlePost(makeCtx(client, { userId: null })),
    AuthenticationError,
  );
  assertEquals(record.rpc.length, 0);
});

Deno.test("GET lists only the caller's own requests", async () => {
  const { client, record } = makeClient({
    rows: [
      {
        id: "req-1",
        status: "completed",
        channel: "web_form",
        received_at: "2026-12-01T00:00:00Z",
        due_at: "2026-12-31T00:00:00Z",
        completed_at: "2026-12-05T00:00:00Z",
      },
    ],
  });
  const res = await handleGet(makeCtx(client));
  assertEquals(res.status, 200);
  assertEquals(
    record.eqCalls.some((e) => e.col === "profile_id" && e.val === USER_ID),
    true,
  );
});

Deno.test("GET ?action=export returns the caller's export, 404 when absent", async () => {
  const present = makeClient({
    exportRow: {
      payload: { exportVersion: "1.0" },
      payload_md5: "abc",
      created_at: "2026-12-05T00:00:00Z",
    },
  });
  const res = await handleGet(makeCtx(present.client, { query: { action: "export" } }));
  assertEquals(res.status, 200);
  assertEquals(
    present.record.eqCalls.some((e) => e.col === "profile_id" && e.val === USER_ID),
    true,
  );

  const absent = makeClient({});
  await assertRejects(
    () => handleGet(makeCtx(absent.client, { query: { action: "export" } })),
    NotFoundError,
  );
});

Deno.test("anonymous GET throws AuthenticationError before any table read", async () => {
  const { client, record } = makeClient();
  await assertRejects(
    () => handleGet(makeCtx(client, { userId: null })),
    AuthenticationError,
  );
  assertEquals(record.fromTables, []);
});

Deno.test("POST rpc failure surfaces as DatabaseError", async () => {
  const { client } = makeClient({ rpcError: { message: "rpc down" } });
  await assertRejects(
    () => handlePost(makeCtx(client, { body: {} })),
    DatabaseError,
  );
});

Deno.test("POST read-back failure surfaces as DatabaseError", async () => {
  const { client } = makeClient({
    rpcData: "req-1",
    singleError: { message: "read down" },
  });
  await assertRejects(
    () => handlePost(makeCtx(client, { body: {} })),
    DatabaseError,
  );
});

Deno.test("GET list and export read failures surface as DatabaseError, not 404", async () => {
  const listed = makeClient({ listError: { message: "list down" } });
  await assertRejects(() => handleGet(makeCtx(listed.client)), DatabaseError);

  const exported = makeClient({ maybeSingleError: { message: "export down" } });
  await assertRejects(
    () => handleGet(makeCtx(exported.client, { query: { action: "export" } })),
    DatabaseError,
  );
});

Deno.test("POST is idempotent at the handler boundary: repeat intake returns the same request", async () => {
  // Dedup itself lives in the request_dsar_access RPC (handlers.ts header);
  // the handler must pass identical args and surface the same row twice,
  // with no second write path of its own.
  const row = {
    id: "req-1",
    status: "identity_verified",
    channel: "web_form",
    received_at: "2026-12-22T00:00:00Z",
    due_at: "2027-01-21T00:00:00Z",
    completed_at: null,
  };
  const { client, record } = makeClient({ rpcData: "req-1", rows: [row] });
  const first = await handlePost(makeCtx(client, { body: { notes: "again" } }));
  const second = await handlePost(makeCtx(client, { body: { notes: "again" } }));
  assertEquals(first.status, 200);
  assertEquals(second.status, 200);
  assertEquals(record.rpc.length, 2);
  assertEquals(record.rpc[0].args, record.rpc[1].args);
  const firstBody = await first.json() as { data: { request: { id: string } } };
  const secondBody = await second.json() as { data: { request: { id: string } } };
  assertEquals(firstBody.data.request.id, "req-1");
  assertEquals(secondBody.data.request.id, "req-1");
});

Deno.test("dsarRequestSchema rejects notes over 2000 chars and accepts absent notes", () => {
  assertThrows(() => dsarRequestSchema.parse({ notes: "x".repeat(2001) }));
  assertEquals(dsarRequestSchema.parse({}), {});
  assertEquals(dsarRequestSchema.parse({ notes: "hi" }), { notes: "hi" });
});
