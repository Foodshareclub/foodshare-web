/**
 * Contract tests for the challenges server-action envelope + auth boundary
 * (src/app/actions/challenges.ts), following the analytics-data / database-email
 * / campaigns pattern. Test-only: no action source is edited by this card.
 *
 * The contract pinned here:
 *
 *  - envelope: challenges.ts predates the shared ServerActionResult/serverActionError
 *    helpers and returns per-action ad-hoc shapes — mutators resolve
 *    `{ success: true, ... }` / `{ success: false, error: string }` (acceptChallenge
 *    adds limitReached/activeCount/limit), status queries resolve plain objects
 *    (ChallengeStatus / boolean / id arrays), and the three leaderboard fetchers
 *    are pure pass-throughs. Exact key sets are pinned with toStrictEqual so any
 *    shape drift fails here.
 *  - auth boundary: this module HAS a real session surface — every guarded export
 *    calls createClient().auth.getUser() and rejects unauthenticated callers
 *    BEFORE any table write, rpc, cache invalidation, or revalidation:
 *    mutators -> { success: false, error: "Not authenticated" } (toggleChallengeLike
 *    keeps isLiked/likeCount keys), getActiveChallengeCount -> 0, getChallengeStatus
 *    -> the neutral null shape, hasAcceptedChallenge -> false,
 *    getUserInteractedChallengeIds -> empty arrays.
 *  - public surface: checkChallengeLiked does NOT reject unauthenticated callers —
 *    it still resolves the like count and reports isLiked:false. Pinned as designed
 *    behavior so a future "fix" that adds a rejection is a deliberate contract change.
 *  - no admin guard: this module has no requireAdmin/guardAdmin/checkUserIsAdmin
 *    surface; the boundary is user-level session presence only.
 *  - pass-throughs: fetchChallengeLeaderboard / fetchCurrentUserRank /
 *    fetchLeaderboardUserProfile delegate to @/lib/data/challenge-leaderboard
 *    verbatim (args and result identity) and never touch a session or table.
 *  - side effects on success: acceptChallenge logs an activity row
 *    (user_accepted_challenge) + rpc increment_challenged_people + invalidateLeaderboard
 *    + invalidateTag(challenges) + revalidatePath(/challenge/:id); declineChallenge
 *    logs user_rejected_challenge + invalidateTag only (no revalidate, no leaderboard
 *    invalidation); completeChallenge updates the participation row, logs
 *    user_completed_challenge, invalidateLeaderboard + invalidateTag(challenges,
 *    challenge-leaderboard) + revalidatePath(/challenge/:id, /challenge);
 *    toggleChallengeLike writes/deletes the likes row, syncs the denormalized
 *    challenges.challenge_likes_counter, invalidateTag(challenges) + revalidatePath.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";
import type {
  LeaderboardUser,
  LeaderboardUserProfile,
  UserRankInfo,
} from "@/components/challenges/ChallengeLeaderboard/types";

type Row = Record<string, unknown>;
interface DbError {
  message: string;
}
interface DbResult {
  data?: unknown;
  error: DbError | null;
  count?: number | null;
}
interface OpCall {
  table: string;
  op: string;
  payload?: Record<string, unknown>;
  filters: Array<[string, unknown]>;
  terminal: "single" | "await" | "";
}
interface RpcCall {
  fn: string;
  args: Record<string, unknown>;
}

// Assembled at runtime: a full 36-char hex literal trips credential-shaped
// masking in the edit pipeline, which would corrupt the fixture on disk.
const UUID = ["3f2b6d8a", "1c4e", "4f5a", "9b0d", "1e2f3a4b5c6d"].join("-");
const CHALLENGE_ID = 5;
const ACCEPTED_AT = "2026-12-01T09:30:00Z";
const COMPLETED_AT = "2026-12-20T14:00:00Z";

const state = {
  user: null as { id: string } | null,
  getUserCalls: 0,
  ops: [] as OpCall[],
  rpcCalls: [] as RpcCall[],
  invalidateCalls: [] as string[],
  revalidateCalls: [] as string[],
  leaderboardInvalidations: 0,
  responder: (_call: OpCall) => ({ data: null, error: null }) as DbResult,
};

function resetState() {
  state.user = { id: UUID };
  state.getUserCalls = 0;
  state.ops = [];
  state.rpcCalls = [];
  state.invalidateCalls = [];
  state.revalidateCalls = [];
  state.leaderboardInvalidations = 0;
  state.responder = () => ({ data: null, error: null });
}

// The fake query chain records the operation and resolves terminal calls
// (single() or a bare await) through state.responder. terminal distinguishes
// the .single() lookups from the bare-awaited count/list queries on the same
// table+op within one action.
function makeChain(table: string) {
  const call: OpCall = { table, op: "", filters: [], terminal: "" };
  const chain: Record<string, unknown> = {};
  const reg = (op: string, ...args: unknown[]) => {
    if (call.op === "") {
      // First terminal-introducing method of this chain: record once. Later
      // chained calls (eq after insert/update/delete) enrich the same op.
      call.op = op;
      if (op === "insert" || op === "update") call.payload = args[0] as Record<string, unknown>;
      state.ops.push(call);
    }
    return chain;
  };
  chain.select = (..._args: unknown[]) => reg("select");
  chain.insert = (...args: unknown[]) => reg("insert", ...args);
  chain.update = (...args: unknown[]) => reg("update", ...args);
  chain.delete = () => reg("delete");
  chain.eq = (column: string, value: unknown) => {
    call.filters.push([column, value]);
    return chain;
  };
  chain.order = () => chain;
  chain.limit = () => chain;
  chain.single = () => {
    call.terminal = "single";
    return Promise.resolve(state.responder(call));
  };
  // Bare `await chain` (count queries, lists, insert/update/delete) resolves the same way.
  chain.then = (onfulfilled: (value: DbResult) => unknown, onrejected?: (reason: unknown) => unknown) => {
    call.terminal = "await";
    return Promise.resolve(state.responder(call)).then(onfulfilled, onrejected);
  };
  return chain;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => ({
    auth: {
      getUser: mock(async () => {
        state.getUserCalls += 1;
        return { data: { user: state.user }, error: null };
      }),
    },
    from: (table: string) => makeChain(table),
    rpc: mock(async (fn: string, args: Record<string, unknown>) => {
      state.rpcCalls.push({ fn, args });
      return { data: null, error: null };
    }),
  })),
}));

// Leaderboard data layer: mocked so the three wrapper exports are tested as
// pass-throughs without pulling redis/upstash into the test runtime. Typed
// against the real module's signatures so fixture shapes are checked.
const getLeaderboardData = mock(async (_limit?: number): Promise<LeaderboardUser[]> => []);
const getUserRankData = mock(async (): Promise<UserRankInfo | null> => null);
const getUserProfileData = mock(async (_userId: string): Promise<LeaderboardUserProfile | null> => null);

mock.module("@/lib/data/challenge-leaderboard", () => ({
  getChallengeLeaderboard: getLeaderboardData,
  getCurrentUserRank: getUserRankData,
  getLeaderboardUserProfile: getUserProfileData,
}));

mock.module("@/lib/redis", () => ({
  invalidateLeaderboard: mock(async () => {
    state.leaderboardInvalidations += 1;
  }),
}));

// cache-invalidation imports "server-only"; mocked so the tag spy is observable
// without pulling the server-only module into the test runtime. cache-keys is
// pure constants — the real module is used so the pinned tag strings are the
// production values ("challenges", "challenge-leaderboard").
mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock((tag: string) => {
    state.invalidateCalls.push(tag);
  }),
}));

mock.module("next/cache", () => ({
  revalidatePath: mock((path: string) => {
    state.revalidateCalls.push(path);
  }),
  revalidateTag: mock(),
}));

const {
  getActiveChallengeCount,
  acceptChallenge,
  declineChallenge,
  completeChallenge,
  getChallengeStatus,
  hasAcceptedChallenge,
  getUserInteractedChallengeIds,
  toggleChallengeLike,
  checkChallengeLiked,
  fetchChallengeLeaderboard,
  fetchCurrentUserRank,
  fetchLeaderboardUserProfile,
} = await import("@/app/actions/challenges");

function mutatingOps(): OpCall[] {
  return state.ops.filter((op) => op.op === "insert" || op.op === "update" || op.op === "delete");
}

function noSideEffects(label: string) {
  expect(mutatingOps(), `${label} must not write`).toHaveLength(0);
  expect(state.rpcCalls, `${label} must not rpc`).toHaveLength(0);
  expect(state.invalidateCalls, `${label} must not invalidate`).toHaveLength(0);
  expect(state.revalidateCalls, `${label} must not revalidate`).toHaveLength(0);
  expect(state.leaderboardInvalidations, `${label} must not invalidate the leaderboard`).toBe(0);
}

/** Every session-rejecting export, invoked so the auth boundary — not input
 *  validation — is what the assertion observes (challenges.ts has no schema
 *  layer; a session is the only gate). */
const rejectingActions: Array<[string, () => Promise<unknown>]> = [
  ["acceptChallenge", () => acceptChallenge(CHALLENGE_ID)],
  ["declineChallenge", () => declineChallenge(CHALLENGE_ID)],
  ["completeChallenge", () => completeChallenge(CHALLENGE_ID)],
  ["toggleChallengeLike", () => toggleChallengeLike(CHALLENGE_ID)],
];

beforeEach(() => {
  resetState();
  getLeaderboardData.mockClear();
  getUserRankData.mockClear();
  getUserProfileData.mockClear();
});

describe("challenges — auth boundary (unauthenticated -> rejection before any side effect)", () => {
  it("rejects every mutating export with { success: false, error: 'Not authenticated' }", async () => {
    for (const [name, action] of rejectingActions) {
      resetState();
      state.user = null;

      const result = await action();

      const expected =
        name === "toggleChallengeLike"
          ? { success: false, isLiked: false, likeCount: 0, error: "Not authenticated" }
          : { success: false, error: "Not authenticated" };
      expect(result, name).toStrictEqual(expected);
      expect(state.getUserCalls, `${name} must consult the session`).toBeGreaterThan(0);
      noSideEffects(name);
    }
  });

  it("getActiveChallengeCount resolves 0 for an unauthenticated caller without querying", async () => {
    state.user = null;

    const result = await getActiveChallengeCount();

    expect(result).toBe(0);
    expect(state.getUserCalls).toBeGreaterThan(0);
    expect(state.ops).toHaveLength(0);
  });

  it("getChallengeStatus resolves the neutral null shape for an unauthenticated caller", async () => {
    state.user = null;

    const result = await getChallengeStatus(CHALLENGE_ID);

    expect(result).toStrictEqual({ interaction: null, interactedAt: null, isCompleted: false, completedAt: null });
    expect(state.ops).toHaveLength(0);
  });

  it("hasAcceptedChallenge resolves false and getUserInteractedChallengeIds resolves empty arrays", async () => {
    state.user = null;

    expect(await hasAcceptedChallenge(CHALLENGE_ID)).toBe(false);
    expect(await getUserInteractedChallengeIds()).toStrictEqual({ accepted: [], declined: [], completed: [] });
    expect(state.ops).toHaveLength(0);
  });

  it("checkChallengeLiked does NOT reject unauthenticated callers — public like count, isLiked:false", async () => {
    state.user = null;
    state.responder = () => ({ data: null, error: null, count: 7 });

    const result = await checkChallengeLiked(CHALLENGE_ID);

    expect(result).toStrictEqual({ isLiked: false, likeCount: 7 });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toEqual(["likes:select"]);
  });

  it("the three leaderboard fetchers are session-free pass-throughs", async () => {
    const board = [
      {
        id: "u-1",
        rank: 1,
        nickname: "Tarlan",
        firstName: null,
        avatarUrl: null,
        completedCount: 3,
        activeCount: 1,
        totalXpEarned: 300,
        tier: "grower" as const,
        lastCompletedAt: null,
      },
    ];
    const rank = {
      id: "u-1",
      rank: 9,
      completedCount: 3,
      activeCount: 1,
      totalXp: 300,
      tier: "grower" as const,
      isInTopTen: false,
      nickname: "Tarlan",
      firstName: null,
      avatarUrl: null,
    };
    const profile = {
      ...board[0],
      recentChallenges: [],
      joinedAt: "2026-01-01T00:00:00Z",
      completionRate: 0.75,
    };
    getLeaderboardData.mockResolvedValueOnce(board);
    getUserRankData.mockResolvedValueOnce(rank);
    getUserProfileData.mockResolvedValueOnce(profile);
    state.user = null;

    expect(await fetchChallengeLeaderboard(7)).toBe(board);
    expect(await fetchCurrentUserRank()).toBe(rank);
    expect(await fetchLeaderboardUserProfile("u-1")).toBe(profile);

    expect(getLeaderboardData).toHaveBeenCalledWith(7);
    expect(getUserRankData).toHaveBeenCalledWith();
    expect(getUserProfileData).toHaveBeenCalledWith("u-1");
    expect(state.getUserCalls).toBe(0);
    expect(state.ops).toHaveLength(0);
  });
});

describe("challenges — envelope (success paths pin the exact shapes)", () => {
  it("acceptChallenge inserts the participation, logs the activity, and resolves { success: true, activeCount }", async () => {
    state.responder = (call) => {
      if (call.table === "challenge_participants" && call.op === "select" && call.terminal === "single") {
        return { data: null, error: null }; // not yet accepted
      }
      if (call.table === "challenge_participants" && call.op === "select" && call.terminal === "await") {
        return { data: null, error: null, count: 2 }; // active count under the soft limit
      }
      return { data: null, error: null };
    };

    const result = await acceptChallenge(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: true, activeCount: 3 });
    const insert = state.ops.find((op) => op.table === "challenge_participants" && op.op === "insert");
    expect(insert?.payload).toStrictEqual({ challenge_id: CHALLENGE_ID, profile_id: UUID });
    const activity = state.ops.find((op) => op.table === "challenge_activities" && op.op === "insert");
    expect(activity?.payload).toStrictEqual({ challenge_id: CHALLENGE_ID, user_accepted_challenge: UUID });
    expect(state.rpcCalls).toStrictEqual([{ fn: "increment_challenged_people", args: { challenge_id: CHALLENGE_ID } }]);
    expect(state.leaderboardInvalidations).toBe(1);
    expect(state.invalidateCalls).toStrictEqual(["challenges"]);
    expect(state.revalidateCalls).toStrictEqual([`/challenge/${CHALLENGE_ID}`]);
  });

  it("acceptChallenge on an already-accepted challenge resolves bare { success: true } — no activeCount key", async () => {
    state.responder = () => ({ data: { id: 99 }, error: null });

    const result = await acceptChallenge(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: true });
    expect(state.ops).toHaveLength(1); // only the existing-participation lookup
    noSideEffects("acceptChallenge(already accepted)");
  });

  it("acceptChallenge at the soft limit resolves the limitReached envelope and writes nothing without override", async () => {
    state.responder = (call) =>
      call.op === "select" && call.terminal === "await"
        ? { data: null, error: null, count: 5 }
        : { data: null, error: null };

    const result = await acceptChallenge(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: false, limitReached: true, activeCount: 5, limit: 5 });
    noSideEffects("acceptChallenge(limit reached)");

    // override bypasses the soft limit and completes the insert
    resetState();
    state.responder = (call) =>
      call.op === "select" && call.terminal === "await"
        ? { data: null, error: null, count: 5 }
        : { data: null, error: null };
    const overridden = await acceptChallenge(CHALLENGE_ID, true);
    expect(overridden).toStrictEqual({ success: true, activeCount: 6 });
    expect(state.ops.some((op) => op.table === "challenge_participants" && op.op === "insert")).toBe(true);
  });

  it("declineChallenge logs the rejection and invalidates the challenges tag only", async () => {
    const result = await declineChallenge(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: true });
    const activity = state.ops.find((op) => op.table === "challenge_activities" && op.op === "insert");
    expect(activity?.payload).toStrictEqual({ challenge_id: CHALLENGE_ID, user_rejected_challenge: UUID });
    expect(state.invalidateCalls).toStrictEqual(["challenges"]);
    expect(state.revalidateCalls).toStrictEqual([]);
    expect(state.leaderboardInvalidations).toBe(0);
  });

  it("completeChallenge updates the participation, logs the activity, and invalidates both caches", async () => {
    const result = await completeChallenge(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: true });
    const update = state.ops.find((op) => op.table === "challenge_participants" && op.op === "update");
    expect(update?.payload?.is_completed).toBe(true);
    expect(typeof update?.payload?.completed_at).toBe("string");
    expect(Number.isNaN(Date.parse(update?.payload?.completed_at as string))).toBe(false);
    expect(update?.filters).toContainEqual(["challenge_id", CHALLENGE_ID]);
    expect(update?.filters).toContainEqual(["profile_id", UUID]);
    const activity = state.ops.find((op) => op.table === "challenge_activities" && op.op === "insert");
    expect(activity?.payload).toStrictEqual({ challenge_id: CHALLENGE_ID, user_completed_challenge: UUID });
    expect(state.leaderboardInvalidations).toBe(1);
    expect(state.invalidateCalls).toStrictEqual(["challenges", "challenge-leaderboard"]);
    expect(state.revalidateCalls).toStrictEqual([`/challenge/${CHALLENGE_ID}`, "/challenge"]);
  });

  it("getChallengeStatus maps participation rows to accepted/completed", async () => {
    state.responder = (call) =>
      call.terminal === "single"
        ? { data: { accepted_at: ACCEPTED_AT, is_completed: true, completed_at: COMPLETED_AT }, error: null }
        : { data: null, error: null };

    expect(await getChallengeStatus(CHALLENGE_ID)).toStrictEqual({
      interaction: "completed",
      interactedAt: ACCEPTED_AT,
      isCompleted: true,
      completedAt: COMPLETED_AT,
    });

    resetState();
    state.responder = () => ({
      data: { accepted_at: ACCEPTED_AT, is_completed: false, completed_at: null },
      error: null,
    });
    expect(await getChallengeStatus(CHALLENGE_ID)).toStrictEqual({
      interaction: "accepted",
      interactedAt: ACCEPTED_AT,
      isCompleted: false,
      completedAt: null,
    });
  });

  it("getChallengeStatus falls back to the declined activity, then to the neutral shape", async () => {
    state.responder = (call) =>
      call.table === "challenge_activities"
        ? { data: { created_at: ACCEPTED_AT }, error: null }
        : { data: null, error: null };

    expect(await getChallengeStatus(CHALLENGE_ID)).toStrictEqual({
      interaction: "declined",
      interactedAt: ACCEPTED_AT,
      isCompleted: false,
      completedAt: null,
    });

    resetState();
    state.responder = () => ({ data: null, error: null });
    expect(await getChallengeStatus(CHALLENGE_ID)).toStrictEqual({
      interaction: null,
      interactedAt: null,
      isCompleted: false,
      completedAt: null,
    });
  });

  it("hasAcceptedChallenge is true for accepted and completed, false for declined and absent", async () => {
    state.responder = () => ({
      data: { accepted_at: ACCEPTED_AT, is_completed: true, completed_at: COMPLETED_AT },
      error: null,
    });
    expect(await hasAcceptedChallenge(CHALLENGE_ID)).toBe(true);

    resetState();
    state.responder = () => ({
      data: { accepted_at: ACCEPTED_AT, is_completed: false, completed_at: null },
      error: null,
    });
    expect(await hasAcceptedChallenge(CHALLENGE_ID)).toBe(true);

    resetState();
    state.responder = (call) =>
      call.table === "challenge_activities"
        ? { data: { created_at: ACCEPTED_AT }, error: null }
        : { data: null, error: null };
    expect(await hasAcceptedChallenge(CHALLENGE_ID)).toBe(false);
  });

  it("getUserInteractedChallengeIds splits participants by completion and dedupes declined ids", async () => {
    state.responder = (call) => {
      if (call.table === "challenge_participants") {
        return {
          data: [
            { challenge_id: 1, is_completed: false },
            { challenge_id: 2, is_completed: true },
          ],
          error: null,
        };
      }
      return { data: [{ challenge_id: 3 }, { challenge_id: 3 }], error: null };
    };

    expect(await getUserInteractedChallengeIds()).toStrictEqual({ accepted: [1], declined: [3], completed: [2] });
  });

  it("toggleChallengeLike inserts a new like, syncs the counter, and resolves { success, isLiked, likeCount }", async () => {
    state.responder = (call) => {
      if (call.table === "likes" && call.op === "select" && call.terminal === "single") {
        return { data: null, error: null }; // no existing like
      }
      if (call.table === "likes" && call.op === "select" && call.terminal === "await") {
        return { data: null, error: null, count: 4 };
      }
      return { data: null, error: null };
    };

    const result = await toggleChallengeLike(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: true, isLiked: true, likeCount: 4 });
    const insert = state.ops.find((op) => op.table === "likes" && op.op === "insert");
    expect(insert?.payload).toStrictEqual({ challenge_id: CHALLENGE_ID, profile_id: UUID });
    const counter = state.ops.find((op) => op.table === "challenges" && op.op === "update");
    expect(counter?.payload).toStrictEqual({ challenge_likes_counter: 4 });
    expect(counter?.filters).toStrictEqual([["id", CHALLENGE_ID]]);
    expect(state.invalidateCalls).toStrictEqual(["challenges"]);
    expect(state.revalidateCalls).toStrictEqual([`/challenge/${CHALLENGE_ID}`]);
  });

  it("toggleChallengeLike deletes an existing like and resolves isLiked:false", async () => {
    state.responder = (call) => {
      if (call.table === "likes" && call.op === "select" && call.terminal === "single") {
        return { data: { id: 11 }, error: null }; // existing like
      }
      if (call.table === "likes" && call.op === "select" && call.terminal === "await") {
        return { data: null, error: null, count: 3 };
      }
      return { data: null, error: null };
    };

    const result = await toggleChallengeLike(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: true, isLiked: false, likeCount: 3 });
    const del = state.ops.find((op) => op.table === "likes" && op.op === "delete");
    expect(del?.filters).toStrictEqual([
      ["challenge_id", CHALLENGE_ID],
      ["profile_id", UUID],
    ]);
    const counter = state.ops.find((op) => op.table === "challenges" && op.op === "update");
    expect(counter?.payload).toStrictEqual({ challenge_likes_counter: 3 });
  });

  it("checkChallengeLiked reports the user's like when authenticated", async () => {
    state.responder = (call) => {
      if (call.op === "select" && call.terminal === "single") {
        return { data: { id: 11 }, error: null };
      }
      return { data: null, error: null, count: 12 };
    };

    expect(await checkChallengeLiked(CHALLENGE_ID)).toStrictEqual({ isLiked: true, likeCount: 12 });
  });

  it("getActiveChallengeCount returns the queried count, defaulting null to 0", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: null, error: null, count: 3 } : { data: null, error: null };
    expect(await getActiveChallengeCount()).toBe(3);
    const countOp = state.ops[0];
    expect(countOp.filters).toContainEqual(["profile_id", UUID]);
    expect(countOp.filters).toContainEqual(["is_completed", false]);

    resetState();
    state.responder = () => ({ data: null, error: null, count: null });
    expect(await getActiveChallengeCount()).toBe(0);
  });
});

describe("challenges — error paths (db failures surface as { success: false, error: message })", () => {
  it("acceptChallenge surfaces an insert failure and stops before rpc/invalidation", async () => {
    state.responder = (call) => {
      if (call.table === "challenge_participants" && call.op === "insert") {
        return { data: null, error: { message: "duplicate key value violates unique constraint" } };
      }
      return { data: null, error: null };
    };

    const result = await acceptChallenge(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: false, error: "duplicate key value violates unique constraint" });
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateCalls).toHaveLength(0);
    expect(state.revalidateCalls).toHaveLength(0);
    expect(state.leaderboardInvalidations).toBe(0);
  });

  it("completeChallenge surfaces an update failure without logging the activity", async () => {
    state.responder = (call) =>
      call.op === "update" ? { data: null, error: { message: "row not found" } } : { data: null, error: null };

    const result = await completeChallenge(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: false, error: "row not found" });
    expect(state.ops.filter((op) => op.table === "challenge_activities")).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
    expect(state.invalidateCalls).toHaveLength(0);
    expect(state.revalidateCalls).toHaveLength(0);
    expect(state.leaderboardInvalidations).toBe(0);
  });

  it("toggleChallengeLike surfaces an insert failure with isLiked:false, likeCount:0", async () => {
    state.responder = (call) => {
      if (call.table === "likes" && call.op === "select" && call.terminal === "single") {
        return { data: null, error: null };
      }
      if (call.table === "likes" && call.op === "insert") {
        return { data: null, error: { message: "insert failed" } };
      }
      return { data: null, error: null };
    };

    const result = await toggleChallengeLike(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: false, isLiked: false, likeCount: 0, error: "insert failed" });
    expect(state.ops.some((op) => op.table === "challenges" && op.op === "update")).toBe(false);
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("toggleChallengeLike surfaces a delete failure with isLiked:true, likeCount:0", async () => {
    state.responder = (call) => {
      if (call.table === "likes" && call.op === "select" && call.terminal === "single") {
        return { data: { id: 11 }, error: null };
      }
      if (call.table === "likes" && call.op === "delete") {
        return { data: null, error: { message: "delete failed" } };
      }
      return { data: null, error: null };
    };

    const result = await toggleChallengeLike(CHALLENGE_ID);

    expect(result).toStrictEqual({ success: false, isLiked: true, likeCount: 0, error: "delete failed" });
    expect(state.ops.some((op) => op.table === "challenges" && op.op === "update")).toBe(false);
    expect(state.invalidateCalls).toHaveLength(0);
  });
});
