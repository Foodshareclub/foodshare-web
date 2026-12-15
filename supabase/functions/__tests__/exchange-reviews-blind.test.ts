/**
 * Blind-reveal exchange review handlers (t_a34aa808).
 *
 * Pins the api-v1-reviews exchange-mode contract at the handler level:
 *  - the reviewee is DERIVED from the room row, never taken from the body
 *    (a compromised client cannot aim a review at a stranger);
 *  - duplicate submission is a clean 409;
 *  - a non-participant's room read (RLS hides it) is a 404, which also
 *    avoids leaking room existence;
 *  - the GET roomId branch requires auth and reads through RLS uncached,
 *    with the reveal flag from the exchange_review_is_revealed helper;
 *  - the submit schema discriminates the two modes: roomId excludes
 *    revieweeId/postId, and post mode still requires both.
 *
 * The blindness itself (who can see what, when) is enforced below RLS and
 * pinned by supabase/tests/exchange_reviews_blind_contract.sql — these
 * tests cover the handler wiring above it.
 */
import { assertEquals, assertRejects } from "@std/assert";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ConflictError, NotFoundError, ValidationError } from "../_shared/errors.ts";
import { submitReview } from "../api-v1-reviews/lib/handlers/submit-review.ts";
import { getReviews } from "../api-v1-reviews/lib/handlers/get-reviews.ts";
import { submitReviewSchema } from "../api-v1-reviews/lib/schemas.ts";
import { createMockRequest } from "./test-utils.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";
import type { QueryParams, SubmitReviewBody } from "../api-v1-reviews/lib/schemas.ts";

const SHARER = "11111111-1111-4111-8111-111111111111";
const REQUESTER = "22222222-2222-4222-8222-222222222222";
const ROOM = "33333333-3333-4333-8333-333333333333";

// ============================================================================
// Mock: supports what the exchange branches use (from/select/eq/single/
// maybeSingle/order + rpc).
// ============================================================================

interface Call {
  table: string;
  kind: string;
  data?: unknown;
  filters: Record<string, unknown>;
}

interface MockOptions {
  room?: { sharer: string; requester: string } | null;
  existingReview?: unknown;
  rows?: unknown[];
  revealed?: boolean;
  insertError?: { code: string; message: string };
}

function exchangeMock(opts: MockOptions = {}) {
  const calls: Call[] = [];
  const rpcCalls: { fn: string; args: unknown }[] = [];
  const client = {
    from(table: string) {
      const call: Call = { table, kind: "select", filters: {} };
      calls.push(call);
      const builder: Record<string, unknown> = {};
      builder.select = (cols?: string) => {
        if (cols) call.kind = "select";
        return builder;
      };
      builder.insert = (data: unknown) => {
        call.kind = "insert";
        call.data = data;
        return builder;
      };
      builder.eq = (col: string, val: unknown) => {
        call.filters[col] = val;
        return builder;
      };
      builder.order = () => builder;
      builder.single = () => {
        if (call.kind === "insert") {
          if (opts.insertError) {
            return Promise.resolve({ data: null, error: opts.insertError });
          }
          return Promise.resolve({ data: call.data, error: null });
        }
        if (call.table === "rooms") {
          return Promise.resolve({
            data: opts.room ?? null,
            error: opts.room ? null : { message: "PGRST116" },
          });
        }
        return Promise.resolve({ data: null, error: { message: "PGRST116" } });
      };
      builder.maybeSingle = () => {
        if (call.table === "exchange_reviews" && call.kind === "select") {
          return Promise.resolve({ data: opts.existingReview ?? null, error: null });
        }
        return Promise.resolve({ data: null, error: null });
      };
      builder.then = (resolve: (v: unknown) => unknown) => {
        if (call.kind === "select" && call.table === "exchange_reviews") {
          return resolve({ data: opts.rows ?? [], error: null, count: (opts.rows ?? []).length });
        }
        return resolve({ data: null, error: { message: "unmocked " + call.table }, count: null });
      };
      return builder;
    },
    rpc: (fn: string, args: unknown) => {
      rpcCalls.push({ fn, args });
      return Promise.resolve({ data: opts.revealed ?? false, error: null });
    },
  };
  return { client: client as unknown as SupabaseClient<any, any, any>, calls, rpcCalls };
}

function postCtx(
  client: SupabaseClient<any, any, any>,
  userId: string | null,
  body: unknown,
) {
  return {
    request: createMockRequest({ method: "POST", path: "/functions/v1/api-v1-reviews" }),
    userId,
    supabase: client,
    body,
    query: {},
    corsHeaders: {},
  } as unknown as HandlerContext<SubmitReviewBody>;
}

function getCtx(
  client: SupabaseClient<any, any, any>,
  userId: string | null,
  query: QueryParams,
) {
  return {
    request: createMockRequest({
      method: "GET",
      path: "/functions/v1/api-v1-reviews",
      searchParams: Object.fromEntries(
        Object.entries(query).map(([k, v]) => [k, String(v)]),
      ),
    }),
    userId,
    supabase: client,
    body: undefined,
    query,
    corsHeaders: {},
  } as unknown as HandlerContext<unknown, QueryParams>;
}

// ============================================================================
// Schema: mode discrimination
// ============================================================================

Deno.test("submitReviewSchema: roomId mode rejects revieweeId/postId", () => {
  const parsed = submitReviewSchema.safeParse({
    roomId: ROOM,
    rating: 5,
    feedback: "Great handoff",
  });
  assertEquals(parsed.success, true);

  const bad = submitReviewSchema.safeParse({
    roomId: ROOM,
    revieweeId: REQUESTER,
    rating: 5,
  });
  assertEquals(bad.success, false);
});

Deno.test("submitReviewSchema: post mode still requires revieweeId + postId", () => {
  const ok = submitReviewSchema.safeParse({
    revieweeId: REQUESTER,
    postId: 7,
    rating: 4,
  });
  assertEquals(ok.success, true);

  const missing = submitReviewSchema.safeParse({ rating: 4 });
  assertEquals(missing.success, false);
});

// ============================================================================
// submitReview: exchange mode
// ============================================================================

Deno.test("submitReview exchange: reviewee is derived from the room, not the body", async () => {
  const { client, calls } = exchangeMock({ room: { sharer: SHARER, requester: REQUESTER } });
  const resp = await submitReview(
    postCtx(client, SHARER, { roomId: ROOM, rating: 5, feedback: "Great handoff" }),
  );
  assertEquals(resp.status, 201);

  const insert = calls.find((c) => c.kind === "insert");
  assertEquals(insert?.table, "exchange_reviews");
  const data = insert?.data as Record<string, unknown>;
  assertEquals(data.reviewer_id, SHARER);
  assertEquals(data.reviewee_id, REQUESTER); // derived: sharer -> requester
  assertEquals(data.room_id, ROOM);
  assertEquals(data.rating, 5);
});

Deno.test("submitReview exchange: requester side derives the sharer as reviewee", async () => {
  const { client, calls } = exchangeMock({ room: { sharer: SHARER, requester: REQUESTER } });
  await submitReview(
    postCtx(client, REQUESTER, { roomId: ROOM, rating: 4 }),
  );
  const insert = calls.find((c) => c.kind === "insert");
  const data = insert?.data as Record<string, unknown>;
  assertEquals(data.reviewer_id, REQUESTER);
  assertEquals(data.reviewee_id, SHARER);
});

Deno.test("submitReview exchange: duplicate submission is a 409", async () => {
  const { client } = exchangeMock({
    room: { sharer: SHARER, requester: REQUESTER },
    existingReview: { id: "existing" },
  });
  const err = await assertRejects(() =>
    submitReview(postCtx(client, SHARER, { roomId: ROOM, rating: 5 }))
  );
  assertEquals(err instanceof ConflictError, true);
});

Deno.test("submitReview exchange: non-participant room read is a 404", async () => {
  const { client } = exchangeMock({ room: null });
  const err = await assertRejects(() =>
    submitReview(postCtx(client, SHARER, { roomId: ROOM, rating: 5 }))
  );
  assertEquals(err instanceof NotFoundError, true);
});

// ============================================================================
// getReviews: exchange mode
// ============================================================================

Deno.test("getReviews exchange: requires auth", async () => {
  const { client } = exchangeMock();
  const err = await assertRejects(() => getReviews(getCtx(client, null, { roomId: ROOM })));
  assertEquals(err instanceof ValidationError, true);
});

Deno.test("getReviews exchange: reads through uncached with the reveal flag", async () => {
  const row = {
    id: "r1",
    room_id: ROOM,
    reviewer_id: SHARER,
    reviewee_id: REQUESTER,
    rating: 5,
    feedback: "Great handoff",
    created_at: "2026-12-15T00:00:00Z",
  };
  const { client, rpcCalls } = exchangeMock({ rows: [row], revealed: true });
  const resp = await getReviews(getCtx(client, SHARER, { roomId: ROOM }));
  assertEquals(resp.status, 200);
  const body = await resp.json() as {
    data: { items: Record<string, unknown>[]; revealed: boolean };
  };
  assertEquals(body.data.revealed, true);
  assertEquals(body.data.items.length, 1);
  assertEquals(body.data.items[0].reviewerId, SHARER);
  assertEquals(body.data.items[0].revieweeId, REQUESTER);
  assertEquals(rpcCalls.length, 1);
  assertEquals(rpcCalls[0].fn, "exchange_review_is_revealed");
});
