/**
 * api-v1-waste — food-waste logging: real-time CO2 & water penalty computation
 * and the record/list/delete handlers.
 *
 * The acceptance this pins: discarded items are recorded, and the CO2 & water
 * footprint penalty is computed in real time from the raw inputs — never read
 * back from a stored column, never a static estimate.
 */

import { assert } from "@std/assert";
import { assertEquals, assertRejects, assertThrows } from "./test-utils.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { AuthenticationError, DatabaseError, NotFoundError } from "../_shared/errors.ts";
import {
  CATEGORY_FACTORS,
  computeWasteImpact,
  WASTE_CATEGORIES,
  WASTE_REASONS,
} from "../api-v1-waste/lib/constants.ts";
import {
  createWasteEntrySchema,
  deleteWasteQuerySchema,
  listWasteQuerySchema,
} from "../api-v1-waste/lib/schemas.ts";
import {
  handleCreateWasteEntry,
  handleDeleteWasteEntry,
  handleListWasteEntries,
} from "../api-v1-waste/lib/handlers.ts";
import type {
  CreateWasteEntryBody,
  DeleteWasteQuery,
  ListWasteQuery,
} from "../api-v1-waste/lib/schemas.ts";

// ── Real-time computation ────────────────────────────────────────────────────

Deno.test("computeWasteImpact applies the canonical per-lb factors and rounds", () => {
  // 2 lbs of produce: 2 * 1.4 = 2.8 lb CO2e; 2 * 35 = 70 gal water
  assertEquals(computeWasteImpact("produce", 2), { co2ImpactLbs: 2.8, waterImpactGal: 70 });
  // 1 lb of meat: 12.5 lb CO2e; 600 gal water
  assertEquals(computeWasteImpact("meat_seafood", 1), { co2ImpactLbs: 12.5, waterImpactGal: 600 });
  // 0.5 lb of dairy: 0.5 * 4.8 = 2.4 lb CO2e; 0.5 * 120 = 60 gal
  assertEquals(computeWasteImpact("dairy", 0.5), { co2ImpactLbs: 2.4, waterImpactGal: 60 });
  // 0 lbs: zero penalty, not an error
  assertEquals(computeWasteImpact("bakery", 0), { co2ImpactLbs: 0, waterImpactGal: 0 });
});

Deno.test("computeWasteImpact rejects unknown categories and invalid weights", () => {
  assertThrows(() => computeWasteImpact("not_a_category" as never, 1), Error);
  assertThrows(() => computeWasteImpact("produce", -1), Error);
  assertThrows(() => computeWasteImpact("produce", NaN), Error);
});

Deno.test("every canonical category has positive factors", () => {
  for (const category of WASTE_CATEGORIES) {
    const factors = CATEGORY_FACTORS[category];
    assert(factors.co2PerLb > 0, `${category} needs a positive CO2 factor`);
    assert(factors.waterPerLb > 0, `${category} needs a positive water factor`);
  }
});

// ── Validation ───────────────────────────────────────────────────────────────

Deno.test("createWasteEntrySchema accepts a complete entry", () => {
  const parsed = createWasteEntrySchema.parse({
    foodName: "Organic spinach",
    category: "produce",
    weight: 0.5,
    cost: 2.5,
    reason: "spoiled",
    date: "2026-11-25",
  });
  assertEquals(parsed.foodName, "Organic spinach");
  assertEquals(parsed.category, "produce");
  assertEquals(parsed.reason, "spoiled");
});

Deno.test("createWasteEntrySchema rejects bad input", () => {
  const valid = {
    foodName: "Organic spinach",
    category: "produce",
    weight: 0.5,
    cost: 2.5,
    reason: "spoiled",
    date: "2026-11-25",
  };
  const cases = [
    { ...valid, foodName: "" },
    { ...valid, foodName: "   " },
    { ...valid, weight: 0 },
    { ...valid, weight: -1 },
    { ...valid, weight: 10001 },
    { ...valid, cost: -0.01 },
    { ...valid, cost: 100001 },
    { ...valid, category: "not_a_category" },
    { ...valid, reason: "not_a_reason" },
    { ...valid, date: "25/11/2026" },
    { ...valid, date: "2026-11-31" },
    { ...valid, date: "2026-13-01" },
  ];
  for (const bad of cases) {
    assertThrows(() => createWasteEntrySchema.parse(bad), Error);
  }
});

Deno.test("list and delete query schemas enforce shape", () => {
  assertEquals(listWasteQuerySchema.parse({}).limit, 50);
  assertEquals(listWasteQuerySchema.parse({ limit: "25" }).limit, 25);
  assertThrows(() => listWasteQuerySchema.parse({ limit: "0" }), Error);
  assertThrows(() => listWasteQuerySchema.parse({ limit: "201" }), Error);

  assertThrows(() => deleteWasteQuerySchema.parse({}), Error);
  assertThrows(() => deleteWasteQuerySchema.parse({ id: "not-a-uuid" }), Error);
  assertEquals(
    deleteWasteQuerySchema.parse({ id: "123e4567-e89b-12d3-a456-426614174000" }).id,
    "123e4567-e89b-12d3-a456-426614174000",
  );
});

// ── Handlers ─────────────────────────────────────────────────────────────────

const VALID_ENTRY = {
  foodName: "Organic spinach",
  category: "produce",
  weight: 2,
  cost: 5,
  reason: "spoiled",
  date: "2026-11-25",
};

function mockCtx<TBody = unknown, TQuery = Record<string, unknown>>(overrides: {
  body?: TBody;
  query?: TQuery;
  userId?: string | null;
  supabase?: unknown;
}): HandlerContext<TBody, TQuery> {
  const hasUserId = "userId" in overrides;
  return {
    request: new Request("http://localhost/"),
    ctx: {},
    userId: hasUserId ? (overrides.userId ?? null) : "user-1",
    supabase: (overrides.supabase ?? {}) as SupabaseClient,
    body: (overrides.body ?? VALID_ENTRY) as TBody,
    query: (overrides.query ?? {}) as TQuery,
    params: {},
    headers: new Headers(),
    idempotencyKey: null,
    corsHeaders: {},
    getSecret: () => Promise.resolve(undefined),
  } as unknown as HandlerContext<TBody, TQuery>;
}

Deno.test("create handler records the entry with real-time computed penalties", async () => {
  const inserted: Record<string, unknown>[] = [];
  const fakeRow = {
    id: "entry-1",
    food_name: VALID_ENTRY.foodName,
    category: VALID_ENTRY.category,
    weight_lbs: VALID_ENTRY.weight,
    cost_usd: VALID_ENTRY.cost,
    discard_date: VALID_ENTRY.date,
    reason: VALID_ENTRY.reason,
    co2_impact_lbs: 2.8,
    water_impact_gal: 70,
    household_id: null,
    profile_id: "user-1",
    created_at: "2026-11-25T00:00:00Z",
  };
  const supabase = {
    auth: { getUser: () => Promise.resolve({ data: { user: { user_metadata: {} } } }) },
    from: (table: string) => {
      assertEquals(table, "waste_logs");
      return {
        insert: (row: Record<string, unknown>) => {
          inserted.push(row);
          return {
            select: () => ({ single: () => Promise.resolve({ data: fakeRow, error: null }) }),
          };
        },
      };
    },
  };
  const ctx = mockCtx<CreateWasteEntryBody>({ supabase });
  const response = await handleCreateWasteEntry(ctx);
  assertEquals(response.status, 201);
  const payload = await response.json();

  // The stored row carries the real-time penalty computed here, not a static number.
  assertEquals(inserted.length, 1);
  assertEquals(inserted[0].food_name, VALID_ENTRY.foodName);
  assertEquals(inserted[0].profile_id, "user-1");
  assertEquals(inserted[0].co2_impact_lbs, 2.8); // 2 lbs * 1.4
  assertEquals(inserted[0].water_impact_gal, 70); // 2 lbs * 35

  // The response carries the penalty recomputed at read time.
  assertEquals(payload.data.entry.co2ImpactLbs, 2.8);
  assertEquals(payload.data.entry.waterImpactGal, 70);
  assertEquals(payload.data.entry.foodName, VALID_ENTRY.foodName);
  assertEquals(payload.data.entry.weight, 2);
});

Deno.test("create handler scopes the insert to the caller's household when present", async () => {
  const householdId = "house-1";
  const inserted: Record<string, unknown>[] = [];
  const fakeRow = {
    id: "entry-2",
    food_name: VALID_ENTRY.foodName,
    category: VALID_ENTRY.category,
    weight_lbs: VALID_ENTRY.weight,
    cost_usd: VALID_ENTRY.cost,
    discard_date: VALID_ENTRY.date,
    reason: VALID_ENTRY.reason,
    co2_impact_lbs: 2.8,
    water_impact_gal: 70,
    household_id: householdId,
    profile_id: "user-1",
    created_at: "2026-11-25T00:00:00Z",
  };
  const supabase = {
    auth: {
      getUser: () =>
        Promise.resolve({ data: { user: { user_metadata: { household_id: householdId } } } }),
    },
    from: () => ({
      insert: (row: Record<string, unknown>) => {
        inserted.push(row);
        return {
          select: () => ({ single: () => Promise.resolve({ data: fakeRow, error: null }) }),
        };
      },
    }),
  };
  const ctx = mockCtx<CreateWasteEntryBody>({ supabase });
  const response = await handleCreateWasteEntry(ctx);
  assertEquals(response.status, 201);
  assertEquals(inserted[0].household_id, householdId);
});

Deno.test("create handler fails closed without auth", async () => {
  const ctx = mockCtx<CreateWasteEntryBody>({ userId: null });
  await assertRejects(() => handleCreateWasteEntry(ctx), AuthenticationError);
});

Deno.test("create handler throws DatabaseError on insert failure", async () => {
  const supabase = {
    auth: { getUser: () => Promise.resolve({ data: { user: { user_metadata: {} } } }) },
    from: () => ({
      insert: () => ({
        select: () => ({
          single: () => Promise.resolve({ data: null, error: { message: "boom" } }),
        }),
      }),
    }),
  };
  const ctx = mockCtx<CreateWasteEntryBody>({ supabase });
  await assertRejects(() => handleCreateWasteEntry(ctx), DatabaseError);
});

Deno.test("list handler returns real-time penalties for the caller's entries", async () => {
  const rows = [
    {
      id: "entry-1",
      food_name: "Spinach",
      category: "produce",
      weight_lbs: 2,
      cost_usd: 5,
      discard_date: "2026-11-25",
      reason: "spoiled",
      co2_impact_lbs: 999, // stored value is ignored — the response is recomputed
      water_impact_gal: 999,
      created_at: "2026-11-25T00:00:00Z",
    },
  ];
  const supabase = {
    from: (table: string) => {
      assertEquals(table, "waste_logs");
      return {
        select: () => ({
          order: () => ({
            limit: () => Promise.resolve({ data: rows, error: null }),
          }),
        }),
      };
    },
  };
  const ctx = mockCtx<unknown, ListWasteQuery>({ query: { limit: 50 }, supabase });
  const response = await handleListWasteEntries(ctx);
  assertEquals(response.status, 200);
  const payload = await response.json();
  assertEquals(payload.data.count, 1);
  // Recomputed from raw inputs — the stored 999 is ignored.
  assertEquals(payload.data.entries[0].co2ImpactLbs, 2.8);
  assertEquals(payload.data.entries[0].waterImpactGal, 70);
});

Deno.test("list handler fails closed without auth", async () => {
  const ctx = mockCtx<unknown, ListWasteQuery>({ userId: null });
  await assertRejects(() => handleListWasteEntries(ctx), AuthenticationError);
});

Deno.test("delete handler removes an entry and returns 204", async () => {
  const supabase = {
    from: () => ({
      delete: () => ({
        eq: () => ({ select: () => Promise.resolve({ data: [{ id: "entry-1" }], error: null }) }),
      }),
    }),
  };
  const ctx = mockCtx<unknown, DeleteWasteQuery>({ query: { id: "entry-1" }, supabase });
  const response = await handleDeleteWasteEntry(ctx);
  assertEquals(response.status, 204);
});

Deno.test("delete handler throws NotFoundError when no row was deleted", async () => {
  const supabase = {
    from: () => ({
      delete: () => ({
        eq: () => ({ select: () => Promise.resolve({ data: [], error: null }) }),
      }),
    }),
  };
  const ctx = mockCtx<unknown, DeleteWasteQuery>({ query: { id: "missing" }, supabase });
  await assertRejects(() => handleDeleteWasteEntry(ctx), NotFoundError);
});

Deno.test("delete handler fails closed without auth", async () => {
  const ctx = mockCtx<unknown, DeleteWasteQuery>({ userId: null });
  await assertRejects(() => handleDeleteWasteEntry(ctx), AuthenticationError);
});

Deno.test("reason and category unions stay in sync with the schema", () => {
  for (const reason of WASTE_REASONS) {
    assert(reason.length > 0);
  }
  for (const category of WASTE_CATEGORIES) {
    assert(CATEGORY_FACTORS[category] !== undefined, `missing factors for ${category}`);
  }
});
