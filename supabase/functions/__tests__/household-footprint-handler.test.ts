/**
 * api-v1-household-footprint — handler wiring.
 *
 * The unit tests (household-footprint.test.ts) pin the penalty model and the
 * aggregation; these pin the handler: household resolution server-side (never
 * from the forgeable JWT `household_id` claim), household scoping of the
 * waste_logs query, the zero-household state, and the DB-error path.
 *
 * The stub supabase client resolves each `from()` chain in place — no network.
 */

import { assertEquals, assertRejects } from "@std/assert";

import { type HandlerContext } from "../_shared/api-handler.ts";
import { DatabaseError } from "../_shared/errors.ts";
import { handleGet } from "../api-v1-household-footprint/lib/handlers.ts";

const USER_ID = "user-00000000-0000-0000-0000-000000000001";
const HOUSEHOLD_ID = "household-00000000-0000-0000-0000-000000000001";

interface EqCall {
  col: string;
  val: unknown;
}

interface StubBehavior {
  /** What the chain resolves with: rows on success, error on failure. */
  resolve: { data: unknown; error: unknown };
}

function makeClient(households: StubBehavior, logs: StubBehavior) {
  const record = {
    households: { eqCalls: [] as EqCall[] },
    logs: { eqCalls: [] as EqCall[] },
  };

  const builder = (table: "households" | "logs", behavior: StubBehavior) => {
    const b = {
      select: () => b,
      eq: (col: string, val: unknown) => {
        record[table].eqCalls.push({ col, val });
        return b;
      },
      order: () => b,
      limit: () => b,
      then: (
        resolve: (r: { data: unknown; error: unknown }) => void,
        reject?: (e: unknown) => void,
      ) => {
        // Mimic the real client: resolve with the fixture, never reject.
        try {
          resolve({ data: behavior.resolve.data, error: behavior.resolve.error });
        } catch (e) {
          if (reject) reject(e);
        }
      },
    };
    return b;
  };

  const client = {
    from: (table: string) => {
      if (table === "households") return builder("households", households);
      if (table === "waste_logs") return builder("logs", logs);
      throw new Error(`unexpected table: ${table}`);
    },
  };

  return { client, record };
}

function makeCtx(client: unknown): HandlerContext {
  return {
    userId: USER_ID,
    supabase: client,
    corsHeaders: {},
    request: new Request("http://localhost/api-v1-household-footprint"),
    ctx: {},
    body: {},
    query: {},
    params: {},
    headers: new Headers(),
    idempotencyKey: null,
  } as unknown as HandlerContext;
}

async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  return await response.json() as Record<string, unknown>;
}

Deno.test("handler: resolves household server-side and scopes the waste_logs query to it", async () => {
  const households = {
    resolve: { data: [{ id: HOUSEHOLD_ID, name: "The Household" }], error: null },
  };
  const logs = {
    resolve: {
      data: [
        {
          id: "log-1",
          food_name: "Organic spinach",
          category: "produce",
          weight_lbs: 2.5,
          cost_usd: 5,
          discard_date: "2026-11-20",
          reason: "spoiled",
        },
        {
          id: "log-2",
          food_name: "Cheddar",
          category: "dairy",
          weight_lbs: 1.0,
          cost_usd: 4,
          discard_date: "2026-11-20",
          reason: "expired",
        },
      ],
      error: null,
    },
  };

  const { client, record } = makeClient(households, logs);
  const response = await handleGet(makeCtx(client));
  assertEquals(response.status, 200);

  // Household resolved from the owned row, never from a JWT claim.
  assertEquals(record.households.eqCalls, [{ col: "created_by", val: USER_ID }]);
  // waste_logs scoped to the resolved household id.
  assertEquals(record.logs.eqCalls, [{ col: "household_id", val: HOUSEHOLD_ID }]);

  const body = await jsonOf(response);
  assertEquals(body.success, true);
  const data = body.data as Record<string, unknown>;
  assertEquals((data.household as Record<string, unknown>).id, HOUSEHOLD_ID);
  const totals = data.totals as Record<string, unknown>;
  assertEquals(totals.entryCount, 2);
  assertEquals(totals.weightLbs, 3.5);
  // produce 2.5 * 1.4 = 3.5 lbs CO2; dairy 1.0 * 4.8 = 4.8 lbs CO2 → 8.3.
  assertEquals(totals.co2Lbs, 8.3);
  // produce 2.5 * 35 = 87.5 → 88 gal; dairy 1.0 * 120 = 120 gal → 208 gal.
  assertEquals(totals.waterGal, 208);
  const daily = data.daily as Array<Record<string, unknown>>;
  assertEquals(daily.length, 1);
  assertEquals(daily[0].date, "2026-11-20");
  assertEquals(daily[0].entryCount, 2);
});

Deno.test("handler: a caller with no household row gets a zeroed footprint, not a 404", async () => {
  const households = { resolve: { data: [], error: null } };
  const logs = { resolve: { data: [], error: null } };

  const { client, record } = makeClient(households, logs);
  const response = await handleGet(makeCtx(client));
  assertEquals(response.status, 200);

  // No waste_logs query at all — nothing to scope.
  assertEquals(record.logs.eqCalls, []);

  const body = await jsonOf(response);
  const data = body.data as Record<string, unknown>;
  assertEquals(data.household, null);
  assertEquals((data.totals as Record<string, unknown>).entryCount, 0);
  assertEquals(data.byCategory, []);
  assertEquals(data.daily, []);
});

Deno.test("handler: a household lookup failure throws DatabaseError", async () => {
  const households = {
    resolve: { data: null, error: { message: "connection refused", code: "ECONNREFUSED" } },
  };
  const logs = { resolve: { data: [], error: null } };

  const { client } = makeClient(households, logs);
  const err = await assertRejects(() => handleGet(makeCtx(client)), DatabaseError);
  assertEquals(err.message, "Unable to resolve household");
});
