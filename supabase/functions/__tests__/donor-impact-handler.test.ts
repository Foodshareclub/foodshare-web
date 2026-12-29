/**
 * api-v1-donor-impact — handler wiring.
 *
 * The unit tests (donor-impact.test.ts) pin the estimate; these pin the
 * handler: the count is scoped to the caller's own profile_id and to arranged
 * food posts only, the response carries totals plus the methodology block,
 * the zero-share state returns zeros, and the DB-error path throws
 * DatabaseError. The stub supabase client resolves each `from()` chain in
 * place — no network.
 */

import { assertEquals, assertRejects } from "@std/assert";

import { type HandlerContext } from "../_shared/api-handler.ts";
import { DatabaseError } from "../_shared/errors.ts";
import { handleGet } from "../api-v1-donor-impact/lib/handlers.ts";

const USER_ID = "user-00000000-0000-0000-0000-000000000001";

interface EqCall {
  col: string;
  val: unknown;
}

function makeClient(opts: { count?: number | null; error?: unknown }) {
  const record = { eqCalls: [] as EqCall[] };

  const builder = {
    select: () => builder,
    eq: (col: string, val: unknown) => {
      record.eqCalls.push({ col, val });
      return builder;
    },
    then: (
      resolve: (r: { count: number | null; error: unknown }) => void,
      reject?: (e: unknown) => void,
    ) => {
      try {
        resolve({ count: opts.count ?? null, error: opts.error ?? null });
      } catch (e) {
        if (reject) reject(e);
      }
    },
  };

  const client = {
    from: (table: string) => {
      if (table === "posts") return builder;
      throw new Error(`unexpected table: ${table}`);
    },
  };

  return { client, record };
}

function makeCtx(client: unknown, userId: string | null = USER_ID): HandlerContext {
  return {
    userId,
    supabase: client,
    corsHeaders: {},
    request: new Request("http://localhost/api-v1-donor-impact"),
    ctx: {},
    body: {},
    query: {},
    params: {},
    headers: new Headers(),
    idempotencyKey: null,
  } as unknown as HandlerContext;
}

Deno.test("handler: counts only the caller's arranged food posts and returns totals + methodology", async () => {
  const { client, record } = makeClient({ count: 7 });
  const response = await handleGet(makeCtx(client));
  assertEquals(response.status, 200);

  // Self-scoped: profile_id is always the caller, plus the claim filters.
  assertEquals(record.eqCalls, [
    { col: "profile_id", val: USER_ID },
    { col: "post_type", val: "food" },
    { col: "is_arranged", val: true },
  ]);

  const body = await response.json() as Record<string, unknown>;
  assertEquals(body.success, true);
  const data = body.data as Record<string, unknown>;
  assertEquals(data.service, "api-v1-donor-impact");
  const totals = data.totals as Record<string, unknown>;
  assertEquals(totals.sharesArranged, 7);
  assertEquals(totals.mealsRescued, 21);
  assertEquals(totals.co2eKg, 28);
  assertEquals(totals.foodSavedKg, 14);
  const methodology = data.methodology as Record<string, unknown>;
  assertEquals(methodology.notMedicalClaim, true);
  assertEquals(typeof methodology.formulas, "object");
  assertEquals(generatedAtOk(data.generatedAt), true);
});

function generatedAtOk(value: unknown): boolean {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

Deno.test("handler: a donor with no arranged shares gets zeros, not a 404", async () => {
  const { client } = makeClient({ count: 0 });
  const response = await handleGet(makeCtx(client));
  assertEquals(response.status, 200);

  const body = await response.json() as Record<string, unknown>;
  const data = body.data as Record<string, unknown>;
  assertEquals(data.totals, {
    sharesArranged: 0,
    mealsRescued: 0,
    co2eKg: 0,
    foodSavedKg: 0,
  });
});

Deno.test("handler: a null count (empty result) is treated as zero", async () => {
  const { client } = makeClient({ count: null });
  const response = await handleGet(makeCtx(client));
  assertEquals(response.status, 200);

  const body = await response.json() as Record<string, unknown>;
  const data = body.data as Record<string, unknown>;
  assertEquals((data.totals as Record<string, unknown>).sharesArranged, 0);
});

Deno.test("handler: an unauthenticated caller is rejected", async () => {
  const { client } = makeClient({ count: 3 });
  await assertRejects(
    () => handleGet(makeCtx(client, null)),
    Error,
  );
});

Deno.test("handler: a count-query failure throws DatabaseError", async () => {
  const { client } = makeClient({ error: { message: "connection refused", code: "ECONNREFUSED" } });
  const err = await assertRejects(() => handleGet(makeCtx(client)), DatabaseError);
  assertEquals(err.message, "Unable to read donation shares");
});
