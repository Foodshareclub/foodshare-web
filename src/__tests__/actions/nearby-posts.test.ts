/**
 * Contract tests for the nearby-posts action envelope (src/app/actions/nearby-posts.ts).
 *
 * Test-gap card t_5704ee63 — fetch-first scan of origin/main (f5d46b78) confirmed
 * 0 test imports for actions/nearby-posts in src/__tests__. This module has ONE
 * runtime export (`saveUserLocation`) plus two exported interfaces; its actual
 * contract, pinned here:
 *
 *  - envelope: `{ success: boolean; error?: string }` — success is exactly
 *    `{ success: true }` (no error key at all); every failure is exactly
 *    `{ success: false, error: <string> }`. No ServerActionResult wrapper.
 *  - validation: coordinates are checked BEFORE any session touch — non-number
 *    or out-of-range lat/lng return "Invalid coordinates" without constructing
 *    a supabase client. Bounds are inclusive: ±90 lat, ±180 lng pass.
 *    Known quirk (documented, not pinned): the typeof guard admits NaN, whose
 *    comparison bounds are all false — a test-only card must not change it.
 *  - auth boundary (REAL session surface, verified present on origin/main):
 *    `supabase.auth.getUser()` — authError OR missing user rejects with
 *    "Not authenticated" before any rpc; the error takes precedence even when
 *    a user object is present. There is NO admin guard in this module (it is
 *    a self-location update) — the session check is the whole boundary, and
 *    requireAdmin/guardAdmin are deliberately not imported.
 *  - rpc contract: on the success path the action calls exactly
 *    rpc("update_user_location", { user_id: <session user id>, lat, lng }) —
 *    the user id comes from the session, never from params.
 *  - cache: only a SUCCESSFUL rpc invalidates CACHE_TAGS.NEARBY_POSTS
 *    ("nearby-posts"); any failure path leaves the cache untouched.
 *  - error paths: rpc errors pass `error.message` through; thrown Errors pass
 *    their message through; a non-Error throw falls back to
 *    "Failed to save location".
 */
import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";
import type { UpdateUserLocationParams, UpdateUserLocationResult } from "@/app/actions/nearby-posts";
import { CACHE_TAGS } from "@/lib/data/cache-keys";

// ============================================================================
// Module mocks — the action's externals are the supabase client and the
// cache-invalidation hook. State is scripted per test.
// ============================================================================

const state = {
  user: { id: "user-1" } as { id: string } | null,
  authError: null as { message: string } | null,
  rpcResult: { error: null as { message: string } | null },
  throwSite: null as null | "createClient" | "getUser" | "rpc",
  throwRaw: false,
  createClientCalls: 0,
  getUserCalls: 0,
  rpcCalls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  invalidateTags: [] as string[],
};

const invalidateTagMock = mock((tag: string) => {
  state.invalidateTags.push(tag);
});

mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: invalidateTagMock,
}));

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    state.createClientCalls += 1;
    if (state.throwSite === "createClient") throw state.throwRaw ? "createClient down" : new Error("createClient down");
    return {
      auth: {
        getUser: mock(async () => {
          state.getUserCalls += 1;
          if (state.throwSite === "getUser") throw new Error("getUser down");
          return { data: { user: state.user }, error: state.authError };
        }),
      },
      rpc: mock(async (fn: string, args: Record<string, unknown>) => {
        state.rpcCalls.push({ fn, args });
        if (state.throwSite === "rpc") throw new Error("rpc down");
        return state.rpcResult;
      }),
    };
  }),
}));

const { saveUserLocation } = await import("@/app/actions/nearby-posts");

// The action console.errors on its failure paths; silence for the suite and
// restore afterwards so sibling files keep the real logger.
const realConsoleError = console.error;
console.error = (() => {}) as typeof console.error;
afterAll(() => {
  console.error = realConsoleError;
});

// ============================================================================
// Helpers
// ============================================================================

const VALID: UpdateUserLocationParams = { lat: 51.5, lng: -0.1 };

function keysOf(result: UpdateUserLocationResult): string[] {
  return Object.keys(result).sort();
}

describe("nearby-posts — saveUserLocation envelope", () => {
  beforeEach(() => {
    state.user = { id: "user-1" };
    state.authError = null;
    state.rpcResult = { error: null };
    state.throwSite = null;
    state.throwRaw = false;
    state.createClientCalls = 0;
    state.getUserCalls = 0;
    state.rpcCalls = [];
    state.invalidateTags = [];
    invalidateTagMock.mockClear();
  });

  it("returns exactly { success: true } on the success path, with the exact rpc call and cache invalidation", async () => {
    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: true });
    expect(keysOf(result)).toEqual(["success"]);

    // Exact rpc contract: function name, session-sourced user id, params passthrough.
    expect(state.rpcCalls).toHaveLength(1);
    expect(state.rpcCalls[0]!.fn).toBe("update_user_location");
    expect(state.rpcCalls[0]!.args).toEqual({ user_id: "user-1", lat: 51.5, lng: -0.1 });

    // Successful rpc invalidates exactly the nearby-posts tag.
    expect(state.invalidateTags).toEqual([CACHE_TAGS.NEARBY_POSTS]);
    expect(CACHE_TAGS.NEARBY_POSTS).toBe("nearby-posts");
  });

  it("rejects non-number coordinates before touching any session", async () => {
    const result = await saveUserLocation({ lat: "51.5", lng: -0.1 } as unknown as UpdateUserLocationParams);

    expect(result).toEqual({ success: false, error: "Invalid coordinates" });
    expect(state.createClientCalls).toBe(0);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateTags).toEqual([]);
  });

  it("accepts the inclusive bounds ±90 lat and ±180 lng", async () => {
    for (const coords of [
      { lat: 90, lng: 0 },
      { lat: -90, lng: 0 },
      { lat: 0, lng: 180 },
      { lat: 0, lng: -180 },
      { lat: 0, lng: 0 },
    ]) {
      const result = await saveUserLocation(coords);
      expect(result).toEqual({ success: true });
    }
    expect(state.rpcCalls).toHaveLength(5);
  });

  it("rejects coordinates just outside the bounds", async () => {
    for (const coords of [
      { lat: 90.0001, lng: 0 },
      { lat: -90.0001, lng: 0 },
      { lat: 0, lng: 180.0001 },
      { lat: 0, lng: -180.0001 },
    ]) {
      const result = await saveUserLocation(coords);
      expect(result).toEqual({ success: false, error: "Invalid coordinates" });
    }
    expect(state.createClientCalls).toBe(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("shapes every failure as exactly { success, error } — no extra keys", async () => {
    const runs: Array<() => Promise<UpdateUserLocationResult>> = [
      () => saveUserLocation({ lat: 999, lng: 0 }),
      () => {
        state.authError = { message: "jwt expired" };
        return saveUserLocation({ lat: 0, lng: 0 });
      },
      () => {
        state.rpcResult = { error: { message: "db exploded" } };
        return saveUserLocation({ lat: 0, lng: 0 });
      },
    ];
    for (const run of runs) {
      const result = await run();
      expect(result.success).toBe(false);
      expect(typeof result.error).toBe("string");
      expect(keysOf(result)).toEqual(["error", "success"]);
    }
  });
});

describe("nearby-posts — auth boundary (getUser rejection, no admin guard)", () => {
  beforeEach(() => {
    state.user = null;
    state.authError = null;
    state.rpcResult = { error: null };
    state.throwSite = null;
    state.throwRaw = false;
    state.createClientCalls = 0;
    state.getUserCalls = 0;
    state.rpcCalls = [];
    state.invalidateTags = [];
    invalidateTagMock.mockClear();
  });

  it("rejects an unauthenticated call (getUser error) with 'Not authenticated', before rpc", async () => {
    state.user = null;
    state.authError = { message: "Auth session missing!" };

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "Not authenticated" });
    expect(state.getUserCalls).toBe(1);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateTags).toEqual([]);
  });

  it("rejects a missing user without an error, before rpc", async () => {
    state.user = null;
    state.authError = null;

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "Not authenticated" });
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateTags).toEqual([]);
  });

  it("lets the auth error take precedence even when a user object is present", async () => {
    state.user = { id: "user-1" };
    state.authError = { message: "jwt expired" };

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "Not authenticated" });
    expect(state.rpcCalls).toHaveLength(0);
  });
});

describe("nearby-posts — failure passthrough", () => {
  beforeEach(() => {
    state.user = { id: "user-1" };
    state.authError = null;
    state.rpcResult = { error: null };
    state.throwSite = null;
    state.throwRaw = false;
    state.createClientCalls = 0;
    state.getUserCalls = 0;
    state.rpcCalls = [];
    state.invalidateTags = [];
    invalidateTagMock.mockClear();
  });

  it("passes the rpc error message through and leaves the cache untouched", async () => {
    state.rpcResult = { error: { message: "permission denied for function" } };

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "permission denied for function" });
    expect(state.invalidateTags).toEqual([]);
  });

  it("passes a thrown createClient Error message through", async () => {
    state.throwSite = "createClient";

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "createClient down" });
  });

  it("passes a thrown getUser Error message through", async () => {
    state.throwSite = "getUser";

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "getUser down" });
  });

  it("passes a thrown rpc Error message through and leaves the cache untouched", async () => {
    state.throwSite = "rpc";

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "rpc down" });
    expect(state.invalidateTags).toEqual([]);
  });

  it("falls back to 'Failed to save location' for a non-Error throw", async () => {
    state.throwSite = "createClient";
    state.throwRaw = true;

    const result = await saveUserLocation(VALID);

    expect(result).toEqual({ success: false, error: "Failed to save location" });
  });
});
