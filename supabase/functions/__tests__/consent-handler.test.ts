/**
 * api-v1-consent — handler wiring.
 *
 * Consent is `requireAuth: false` by design (index.ts:44): pre-login web
 * visitors record via a client-generated visitor_id, authenticated subjects
 * are keyed by the JWT userId. There is no service-JWT gate on this surface
 * to pin — the auth behaviour under test is subject resolution: anonymous
 * visitor allowed, authenticated userId wins over any visitorId, and a
 * subjectless call is rejected. The factory-level 401/503 stance for
 * requireAuth routes is covered generically in api-handler.test.ts.
 *
 * The fake client is stateful: inserts land in an in-memory table, updates
 * honour the `.is("withdrawn_at", null)` + eq filters, and reads return the
 * latest matching row — so record → current → withdraw → current exercises
 * the real handler transitions, including withdraw idempotency (a second
 * withdraw of an already-withdrawn receipt is still `withdrawn: true`).
 */

import { assertEquals, assertRejects } from "@std/assert";

import { type HandlerContext } from "../_shared/api-handler.ts";
import { ValidationError } from "../_shared/errors.ts";
import { handleCurrent, handleRecord, handleWithdraw } from "../api-v1-consent/lib/handlers.ts";

const USER_ID = "user-00000000-0000-0000-0000-000000000001";
const VISITOR_ID = "visitor-abc12345";

type Row = Record<string, unknown> & { created_at: string };

function makeClient(opts: { insertError?: unknown; readError?: unknown } = {}) {
  const rows: Row[] = [];
  const inserts: Row[] = [];
  let seq = 0;

  function makeBuilder() {
    const state = {
      mode: "select" as "select" | "update",
      updateValues: {} as Record<string, unknown>,
      filters: [] as { col: string; val: unknown }[],
      isNullCols: [] as string[],
    };
    const builder: Record<string, unknown> = {};
    builder.select = () => builder;
    builder.order = () => builder;
    builder.limit = () => builder;
    builder.eq = (col: string, val: unknown) => {
      state.filters.push({ col, val });
      return builder;
    };
    builder.is = (col: string, val: unknown) => {
      if (val === null) state.isNullCols.push(col);
      return builder;
    };
    builder.update = (values: Record<string, unknown>) => {
      state.mode = "update";
      state.updateValues = values;
      return builder;
    };
    builder.insert = (payload: Record<string, unknown>) => {
      if (opts.insertError) {
        return Promise.resolve({ error: opts.insertError });
      }
      const row = {
        withdrawn_at: null,
        ...payload,
        created_at: new Date(Date.now() + ++seq).toISOString(),
      } as Row;
      rows.push(row);
      inserts.push(row);
      return Promise.resolve({ error: null });
    };
    builder.maybeSingle = () => {
      if (opts.readError) {
        return Promise.resolve({ data: null, error: opts.readError });
      }
      const matches = rows.filter((r) =>
        state.filters.every((f) => r[f.col] === f.val) &&
        state.isNullCols.every((c) => r[c] === null || r[c] === undefined)
      );
      if (state.mode === "update") {
        const target = matches[0];
        if (!target) return Promise.resolve({ data: null, error: null });
        Object.assign(target, state.updateValues);
        return Promise.resolve({ data: target, error: null });
      }
      const latest = [...matches].sort((a, b) => b.created_at.localeCompare(a.created_at))[0] ??
        null;
      return Promise.resolve({ data: latest, error: null });
    };
    return builder;
  }

  return {
    client: {
      from: (table: string) => {
        if (table !== "consent_receipts") throw new Error(`unexpected table: ${table}`);
        return makeBuilder();
      },
    },
    rows,
    inserts,
  };
}

function makeCtx(
  client: unknown,
  opts: { userId?: string | null; body?: unknown; url?: string } = {},
): HandlerContext {
  return {
    userId: opts.userId === undefined ? null : opts.userId,
    supabase: {},
    rpcClient: client,
    corsHeaders: {},
    request: new Request(opts.url ?? "http://localhost/api-v1-consent"),
    ctx: {},
    body: opts.body ?? {},
    query: {},
    params: {},
    headers: new Headers(),
    idempotencyKey: null,
  } as unknown as HandlerContext;
}

async function dataOf(res: Response): Promise<Record<string, unknown>> {
  const body = await res.json() as { data: Record<string, unknown> };
  return body.data;
}

const PURPOSES = {
  essential: true,
  analytics: false,
  marketing: false,
  personalization: false,
  locationTracking: false,
  thirdPartySharing: false,
};

Deno.test("record: anonymous visitor records a receipt (201) and current reads it back", async () => {
  const { client } = makeClient();
  const res = await handleRecord(makeCtx(client, {
    body: { purposes: PURPOSES, visitorId: VISITOR_ID },
  }));
  assertEquals(res.status, 201);
  const data = await dataOf(res);
  assertEquals(data.recorded, true);
  assertEquals(typeof data.receiptId, "string");
  assertEquals((data.receiptId as string).startsWith("cr_"), true);

  const cur = await handleCurrent(makeCtx(client, {
    url: `http://localhost/api-v1-consent/current?visitorId=${VISITOR_ID}`,
  }));
  assertEquals(cur.status, 200);
  const curData = await dataOf(cur);
  assertEquals(curData.consented, true);
  assertEquals(curData.receiptId, data.receiptId);
  assertEquals(curData.policyVersion, "2026-12-22");
});

Deno.test("record: authenticated userId wins over visitorId", async () => {
  const { client, inserts } = makeClient();
  const res = await handleRecord(makeCtx(client, {
    userId: USER_ID,
    body: { purposes: PURPOSES, visitorId: VISITOR_ID },
  }));
  assertEquals(res.status, 201);
  assertEquals(inserts.length, 1);
  assertEquals(inserts[0].user_id, USER_ID);
  assertEquals(inserts[0].visitor_id, undefined);
});

Deno.test("record: no userId and no visitorId is rejected before any write", async () => {
  const { client, inserts } = makeClient();
  await assertRejects(
    () => handleRecord(makeCtx(client, { body: { purposes: PURPOSES } })),
    ValidationError,
  );
  assertEquals(inserts.length, 0);
});

Deno.test("record: invalid purposes / unknown source / short visitorId are rejected", async () => {
  const { client, inserts } = makeClient();
  await assertRejects(
    () => handleRecord(makeCtx(client, { body: { purposes: {}, visitorId: VISITOR_ID } })),
  );
  await assertRejects(
    () =>
      handleRecord(makeCtx(client, {
        body: { purposes: { bogus: true }, visitorId: VISITOR_ID },
      })),
  );
  await assertRejects(
    () =>
      handleRecord(makeCtx(client, {
        body: { purposes: PURPOSES, source: "pigeon", visitorId: VISITOR_ID },
      })),
  );
  await assertRejects(
    () => handleRecord(makeCtx(client, { body: { purposes: PURPOSES, visitorId: "short" } })),
  );
  assertEquals(inserts.length, 0);
});

Deno.test("record: insert failure surfaces as ValidationError", async () => {
  const { client } = makeClient({ insertError: { message: "db down" } });
  await assertRejects(
    () => handleRecord(makeCtx(client, { body: { purposes: PURPOSES, visitorId: VISITOR_ID } })),
    ValidationError,
  );
});

Deno.test("withdraw: stamps the active receipt and current then reports not consented", async () => {
  const { client } = makeClient();
  const rec = await dataOf(
    await handleRecord(makeCtx(client, {
      body: { purposes: PURPOSES, visitorId: VISITOR_ID },
    })),
  );
  const res = await handleWithdraw(makeCtx(client, {
    body: { visitorId: VISITOR_ID, receiptId: rec.receiptId },
  }));
  assertEquals(res.status, 200);
  const data = await dataOf(res);
  assertEquals(data.withdrawn, true);
  assertEquals(data.receiptId, rec.receiptId);

  const curData = await dataOf(
    await handleCurrent(makeCtx(client, {
      url: `http://localhost/api-v1-consent/current?visitorId=${VISITOR_ID}`,
    })),
  );
  assertEquals(curData.consented, false);
  assertEquals(curData.purposes, {});
  assertEquals(typeof curData.withdrawnAt, "string");
});

Deno.test("withdraw: idempotent — withdrawing an already-withdrawn or unknown receipt still succeeds", async () => {
  const { client } = makeClient();
  await handleRecord(makeCtx(client, { body: { purposes: PURPOSES, visitorId: VISITOR_ID } }));
  const first = await dataOf(
    await handleWithdraw(makeCtx(client, {
      body: { visitorId: VISITOR_ID },
    })),
  );
  assertEquals(first.withdrawn, true);
  // Second withdraw: no active row remains, handler must not error.
  const second = await dataOf(
    await handleWithdraw(makeCtx(client, {
      body: { visitorId: VISITOR_ID },
    })),
  );
  assertEquals(second.withdrawn, true);
  // Never-recorded subject: same idempotent success.
  const never = await dataOf(
    await handleWithdraw(makeCtx(client, {
      body: { visitorId: "visitor-never-1" },
    })),
  );
  assertEquals(never.withdrawn, true);
});

Deno.test("withdraw: subjectless and short-visitor calls are rejected", async () => {
  const { client } = makeClient();
  await assertRejects(
    () => handleWithdraw(makeCtx(client, { body: {} })),
    ValidationError,
  );
  await assertRejects(
    () => handleWithdraw(makeCtx(client, { body: { visitorId: "short" } })),
  );
});

Deno.test("current: no receipt reports consented:false; subjectless call is rejected", async () => {
  const { client } = makeClient();
  const data = await dataOf(
    await handleCurrent(makeCtx(client, {
      url: `http://localhost/api-v1-consent/current?visitorId=${VISITOR_ID}`,
    })),
  );
  assertEquals(data.consented, false);
  assertEquals(data.purposes, {});
  assertEquals(data.receiptId, null);

  await assertRejects(
    () => handleCurrent(makeCtx(client, { url: "http://localhost/api-v1-consent/current" })),
    ValidationError,
  );
});

Deno.test("current: read failure surfaces as ValidationError", async () => {
  const { client } = makeClient({ readError: { message: "db down" } });
  await assertRejects(
    () =>
      handleCurrent(makeCtx(client, {
        url: `http://localhost/api-v1-consent/current?visitorId=${VISITOR_ID}`,
      })),
    ValidationError,
  );
});
