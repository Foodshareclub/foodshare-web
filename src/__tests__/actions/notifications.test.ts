/**
 * Contract tests for the notifications server-action envelope + auth boundary
 * (src/app/actions/notifications.ts), following the database-email / analytics-data
 * pattern. Test-only: this card edits no action source.
 *
 * The contract pinned here:
 *
 *  - envelope: every export returns the typed ServerActionResult union from
 *    @/lib/errors — success exactly { success: true, data } (void actions
 *    resolve successVoid(): { success: true, data: undefined }; the count and
 *    preferences reads return INLINE { success: true, data } objects, not
 *    serverActionSuccess), failure exactly { success: false, error: { message,
 *    code } } with exactly two error keys (no `details` ever emitted by
 *    serverActionError). Exact key sets are pinned with toStrictEqual so the
 *    shapes cannot drift silently.
 *
 *  - auth boundary: every export opens with verifyAuth() = createClient() +
 *    auth.getUser() and rejects an unauthenticated caller (or a getUser ERROR,
 *    even with a user present) with
 *    { success: false, error: { message: "You must be logged in", code:
 *    "UNAUTHORIZED" } } — BEFORE any DB op, rpc, cache invalidation, or
 *    revalidate. The raw session error is DISCARDED (the rejection message is
 *    the fixed string, never the session's). No export consults
 *    @/lib/data/admin-check: there is no admin surface, pinned by a spy that
 *    must stay at zero on every path.
 *
 *  - ordering: markNotificationAsRead / deleteNotification validate the UUID
 *    BEFORE auth (invalid id + no session -> VALIDATION_ERROR, not
 *    UNAUTHORIZED); updateNotificationPreferences runs its zod schema BEFORE
 *    auth the same way.
 *
 *  - validation: uuid exports reject empty/non-uuid ids with "Invalid
 *    notification ID" / VALIDATION_ERROR; the preferences schema has three
 *    OPTIONAL booleans (messages/new_listings/reservations) — wrong-typed
 *    fields fail with the first zod issue's message, an empty object passes,
 *    and unknown keys are stripped (zod non-strict) so they never reach the
 *    persisted merge.
 *
 *  - scoping: every user_notifications op filters recipient_id = user.id
 *    (mark-as-read/delete additionally pin the notification id); the rpc
 *    exports pass p_user_id = user.id as the FIRST argument payload key. No
 *    export can address another user's rows.
 *
 *  - side effects on success: the four table exports invalidate
 *    getNotificationTags(user.id) = ["notifications", "notifications-unread",
 *    "user-notifications-<id>"]; updateNotificationPreferences and
 *    updateNotificationSettingsAction invalidate ["profile-<id>"];
 *    updateCategoryChannelAction the same. revalidatePath is pinned per
 *    export: "/settings" for updateNotificationPreferences,
 *    "/settings/notifications" for the two settings exports, none elsewhere.
 *
 *  - error paths: table/op db failures surface the db message verbatim with
 *    code DATABASE_ERROR and never invalidate; the catch branches DIVERGE —
 *    the five table/validation exports resolve fixed messages ("Failed to
 *    mark notification as read", ..., "Failed to get notification count")
 *    with code UNKNOWN_ERROR, while the three rpc exports forward the thrown
 *    error's OWN message ((error as Error).message) with the same code —
 *    pinned as-is so the asymmetry cannot drift silently. updateNotification-
 *    Preferences ignores a FAILED profile select (it destructures only `data`):
 *    the merge proceeds from {} and the update still runs — pinned as the
 *    module's real behavior, not idealized.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { FullNotificationPreferencesData } from "@/types";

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
  selectArgs?: unknown[];
  filters: Array<[string, unknown]>;
}
interface RpcCall {
  fn: string;
  args: Record<string, unknown>;
}
// The awaited chain response: data/error plus the top-level `count` PostgREST
// attaches to `select("*", { count: "exact", head: true })` responses.
interface ChainResponse {
  data: ResponderData;
  error: DbError | null;
  count?: number | null;
}

const USER_ID = "user-1";
const NOTIF_ID = "550e8400-e29b-41d4-a716-446655440000";

const NOTIFICATION_TAGS = ["notifications", "notifications-unread", `user-notifications-${USER_ID}`];
const PROFILE_TAG = `profile-${USER_ID}`;

const state = {
  user: null as { id: string } | null,
  userError: null as { message: string } | null,
  getUserCalls: 0,
  adminCheckCalls: 0,
  ops: [] as OpCall[],
  rpcCalls: [] as RpcCall[],
  rpcData: null as unknown,
  rpcError: null as DbError | null,
  responder: (_call: OpCall) => ({ data: null, error: null }) as ChainResponse,
  invalidateCalls: [] as string[],
  revalidateCalls: [] as string[],
  createClientThrows: null as Error | null,
};

function resetState() {
  state.user = { id: USER_ID };
  state.userError = null;
  state.getUserCalls = 0;
  state.adminCheckCalls = 0;
  state.ops = [];
  state.rpcCalls = [];
  state.rpcData = null;
  state.rpcError = null;
  state.responder = () => ({ data: null, error: null });
  state.invalidateCalls = [];
  state.revalidateCalls = [];
  state.createClientThrows = null;
}

// The fake query chain records the operation and resolves terminal calls
// (single() or a bare await) through state.responder.
function makeChain(table: string) {
  const call: OpCall = { table, op: "", filters: [] };
  const chain: Record<string, unknown> = {};
  const reg = (op: string, ...args: unknown[]) => {
    if (call.op === "") {
      // First terminal-introducing method of this chain: record once. Later
      // chained calls (select/eq after update) enrich the same op.
      call.op = op;
      if (op === "update") call.payload = args[0] as Record<string, unknown>;
      state.ops.push(call);
    }
    return chain;
  };
  chain.select = (...args: unknown[]) => {
    call.selectArgs = args;
    return reg("select");
  };
  chain.update = (...args: unknown[]) => reg("update", ...args);
  chain.delete = () => reg("delete");
  chain.eq = (column: string, value: unknown) => {
    call.filters.push([column, value]);
    return chain;
  };
  chain.single = () => Promise.resolve(state.responder(call));
  // Bare `await chain` (update().eq(), delete().eq()) resolves the same way.
  chain.then = (onfulfilled: (value: ChainResponse) => unknown, onrejected?: (reason: unknown) => unknown) =>
    Promise.resolve(state.responder(call)).then(onfulfilled, onrejected);
  return chain;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    if (state.createClientThrows) throw state.createClientThrows;
    return {
      auth: {
        getUser: mock(async () => {
          state.getUserCalls += 1;
          return { data: { user: state.user }, error: state.userError };
        }),
      },
      from: (table: string) => makeChain(table),
      rpc: mock(async (fn: string, args: Record<string, unknown>) => {
        state.rpcCalls.push({ fn, args });
        return { data: state.rpcData, error: state.rpcError };
      }),
    };
  }),
}));

// Absence-of-admin pin: the module must never import or consult admin-check.
// Any call on any path fires this spy and fails the contract.
mock.module("@/lib/data/admin-check", () => ({
  checkUserIsAdmin: mock(async (userId: string) => {
    state.adminCheckCalls += 1;
    return { isAdmin: true, isSuperAdmin: false, roles: ["admin"], userId };
  }),
}));

// cache-invalidation imports "server-only"; mocked so the tag spy is observable
// without pulling the server-only module into the test runtime.
mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock((tag: string) => {
    state.invalidateCalls.push(tag);
  }),
}));

// The global preload (src/__tests__/setup.ts) stubs getNotificationTags to [].
// The real cache-keys builds [notifications, notifications-unread,
// user-notifications-<id>]; this faithful re-mock pins the REAL invalidation
// contract (the preload comment sanctions per-test overrides). CACHE_TAGS
// mirrors the preload's Proxy convention: static strings for the notification
// tags, generated `kebab-<id>` functions for PROFILE/USER_NOTIFICATIONS —
// identical outputs to the real module for everything notifications.ts uses.
const FAITHFUL_STATIC_TAGS: Record<string, string> = {
  NOTIFICATIONS: "notifications",
  NOTIFICATIONS_UNREAD: "notifications-unread",
};

mock.module("@/lib/data/cache-keys", () => ({
  CACHE_TAGS: new Proxy(
    {},
    {
      get: (_t, prop) => {
        if (typeof prop !== "string") return "";
        if (prop in FAITHFUL_STATIC_TAGS) return FAITHFUL_STATIC_TAGS[prop];
        return (id: unknown) => `${prop.toLowerCase().replace(/_/g, "-")}-${id}`;
      },
    },
  ),
  CACHE_DURATIONS: { short: 60, medium: 300, long: 3600 },
  CACHE_PROFILES: {},
  invalidateTag: () => {},
  logCacheOperation: () => {},
  getNotificationTags: (userId?: string) => {
    const tags = [FAITHFUL_STATIC_TAGS.NOTIFICATIONS, FAITHFUL_STATIC_TAGS.NOTIFICATIONS_UNREAD];
    if (userId) tags.push(`user-notifications-${userId}`);
    return tags;
  },
  getProductTags: () => [],
  getProfileTags: () => [],
  getForumTags: () => [],
  getChallengeTags: () => [],
  getAdminTags: () => [],
  getNewsletterTags: () => [],
  invalidateAdminCaches: () => {},
  getPostActivityTags: () => [],
  invalidatePostActivityCaches: () => {},
  invalidateNewsletterCaches: () => {},
  getEmailTags: () => [],
  invalidateEmailCaches: () => {},
}));

mock.module("next/cache", () => ({
  revalidatePath: mock((path: string) => {
    state.revalidateCalls.push(path);
  }),
  revalidateTag: mock(() => {}),
}));

const {
  markNotificationAsRead,
  markAllNotificationsAsRead,
  deleteNotification,
  deleteReadNotifications,
  updateNotificationPreferences,
  getUnreadNotificationCount,
  getFullNotificationPreferences,
  updateNotificationSettingsAction,
  updateCategoryChannelAction,
} = await import("@/app/actions/notifications");

const UNAUTH_REJECTION = { success: false, error: { message: "You must be logged in", code: "UNAUTHORIZED" } } as const;

/** Every export invoked with representative arguments. */
const allExports: Array<[string, () => Promise<unknown>]> = [
  ["markNotificationAsRead", () => markNotificationAsRead(NOTIF_ID)],
  ["markAllNotificationsAsRead", () => markAllNotificationsAsRead()],
  ["deleteNotification", () => deleteNotification(NOTIF_ID)],
  ["deleteReadNotifications", () => deleteReadNotifications()],
  ["updateNotificationPreferences", () => updateNotificationPreferences({ messages: true })],
  ["getUnreadNotificationCount", () => getUnreadNotificationCount()],
  ["getFullNotificationPreferences", () => getFullNotificationPreferences()],
  ["updateNotificationSettingsAction", () => updateNotificationSettingsAction({ email: true })],
  ["updateCategoryChannelAction", () => updateCategoryChannelAction("reservations", "email", true)],
];

/** The five table exports whose catch branch resolves a FIXED message. */
const fixedCatchActions: Array<[string, () => Promise<unknown>, string]> = [
  ["markNotificationAsRead", () => markNotificationAsRead(NOTIF_ID), "Failed to mark notification as read"],
  ["markAllNotificationsAsRead", () => markAllNotificationsAsRead(), "Failed to mark all notifications as read"],
  ["deleteNotification", () => deleteNotification(NOTIF_ID), "Failed to delete notification"],
  ["deleteReadNotifications", () => deleteReadNotifications(), "Failed to delete read notifications"],
  [
    "updateNotificationPreferences",
    () => updateNotificationPreferences({}),
    "Failed to update notification preferences",
  ],
  ["getUnreadNotificationCount", () => getUnreadNotificationCount(), "Failed to get notification count"],
];

/** The three rpc exports whose catch branch forwards the thrown message. */
const forwardingCatchActions: Array<[string, () => Promise<unknown>]> = [
  ["getFullNotificationPreferences", () => getFullNotificationPreferences()],
  ["updateNotificationSettingsAction", () => updateNotificationSettingsAction({ email: true })],
  ["updateCategoryChannelAction", () => updateCategoryChannelAction("reservations", "push", false)],
];

beforeEach(() => {
  resetState();
});

describe("notifications — envelope (success paths pin the exact shape)", () => {
  it("markNotificationAsRead returns successVoid, stamps is_read + read_at scoped to the user, invalidates the three notification tags", async () => {
    const result = await markNotificationAsRead(NOTIF_ID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    const op = state.ops[0];
    expect(op.table).toBe("user_notifications");
    expect(op.op).toBe("update");
    expect(op.payload?.is_read).toBe(true);
    expect(isNaN(Date.parse(String(op.payload?.read_at)))).toBe(false);
    expect(op.filters).toStrictEqual([
      ["id", NOTIF_ID],
      ["recipient_id", USER_ID],
    ]);
    expect(state.invalidateCalls).toStrictEqual(NOTIFICATION_TAGS);
    expect(state.revalidateCalls).toStrictEqual([]);
  });

  it("markAllNotificationsAsRead returns successVoid and scopes the bulk update to unread rows of the user", async () => {
    const result = await markAllNotificationsAsRead();

    expect(result).toStrictEqual({ success: true, data: undefined });
    const op = state.ops[0];
    expect(`${op.table}:${op.op}`).toBe("user_notifications:update");
    expect(op.payload?.is_read).toBe(true);
    expect(isNaN(Date.parse(String(op.payload?.read_at)))).toBe(false);
    expect(op.filters).toStrictEqual([
      ["recipient_id", USER_ID],
      ["is_read", false],
    ]);
    expect(state.invalidateCalls).toStrictEqual(NOTIFICATION_TAGS);
  });

  it("deleteNotification returns successVoid and deletes the id scoped to the user", async () => {
    const result = await deleteNotification(NOTIF_ID);

    expect(result).toStrictEqual({ success: true, data: undefined });
    const op = state.ops[0];
    expect(`${op.table}:${op.op}`).toBe("user_notifications:delete");
    expect(op.filters).toStrictEqual([
      ["id", NOTIF_ID],
      ["recipient_id", USER_ID],
    ]);
    expect(state.invalidateCalls).toStrictEqual(NOTIFICATION_TAGS);
  });

  it("deleteReadNotifications returns successVoid and deletes only the user's read rows", async () => {
    const result = await deleteReadNotifications();

    expect(result).toStrictEqual({ success: true, data: undefined });
    const op = state.ops[0];
    expect(`${op.table}:${op.op}`).toBe("user_notifications:delete");
    expect(op.filters).toStrictEqual([
      ["recipient_id", USER_ID],
      ["is_read", true],
    ]);
    expect(state.invalidateCalls).toStrictEqual(NOTIFICATION_TAGS);
  });

  it("updateNotificationPreferences merges the validated fields over the stored prefs, invalidates the profile tag, revalidates /settings", async () => {
    state.responder = (call) =>
      call.op === "select"
        ? { data: { notification_preferences: { email_digest: true, other: 3 } }, error: null }
        : { data: null, error: null };

    const result = await updateNotificationPreferences({ messages: true, reservations: false });

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toStrictEqual(["profiles:select", "profiles:update"]);
    expect(state.ops[0].selectArgs).toStrictEqual(["notification_preferences"]);
    expect(state.ops[0].filters).toStrictEqual([["id", USER_ID]]);
    expect(state.ops[1].payload).toStrictEqual({
      notification_preferences: { email_digest: true, other: 3, messages: true, reservations: false },
    });
    expect(state.ops[1].filters).toStrictEqual([["id", USER_ID]]);
    expect(state.invalidateCalls).toStrictEqual([PROFILE_TAG]);
    expect(state.revalidateCalls).toStrictEqual(["/settings"]);
  });

  it("updateNotificationPreferences strips unknown keys so they never reach the persisted merge", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: { notification_preferences: {} }, error: null } : { data: null, error: null };

    await updateNotificationPreferences({ messages: true, bogus: "x" } as never);

    expect(state.ops[1].payload).toStrictEqual({ notification_preferences: { messages: true } });
  });

  it("getUnreadNotificationCount returns an inline { success, data } with the exact count and a head-only select", async () => {
    // PostgREST rides the count on the response top level, not inside `data`.
    state.responder = () => ({ data: null, error: null, count: 7 });

    const result = await getUnreadNotificationCount();

    expect(result).toStrictEqual({ success: true, data: 7 });
    const op = state.ops[0];
    expect(`${op.table}:${op.op}`).toBe("user_notifications:select");
    expect(op.selectArgs).toStrictEqual(["*", { count: "exact", head: true }]);
    expect(op.filters).toStrictEqual([
      ["recipient_id", USER_ID],
      ["is_read", false],
    ]);
    expect(state.invalidateCalls).toStrictEqual([]);
    expect(state.revalidateCalls).toStrictEqual([]);
  });

  it("getUnreadNotificationCount coerces a null count to 0", async () => {
    state.responder = () => ({ data: null, error: null, count: null });

    expect(await getUnreadNotificationCount()).toStrictEqual({ success: true, data: 0 });
  });

  it("getFullNotificationPreferences returns an inline { success, data } echoing the rpc payload verbatim", async () => {
    const payload: FullNotificationPreferencesData = {
      settings: {
        push_enabled: true,
        email_enabled: false,
        sms_enabled: false,
        telegram_enabled: false,
        telegram_linked: false,
        telegram_id: null,
        telegram_username: null,
        phone_number: null,
        phone_verified: false,
        quiet_hours: { enabled: false, start: "22:00", end: "07:00", timezone: "UTC" },
        digest: { daily_enabled: false, daily_time: "08:00", weekly_enabled: false, weekly_day: 1 },
        dnd: { enabled: false, until: null },
      },
      preferences: { reservations: { email: { enabled: true, frequency: "instant" } } },
    };
    state.rpcData = payload;

    const result = await getFullNotificationPreferences();

    expect(result).toStrictEqual({ success: true, data: payload });
    expect(state.rpcCalls).toStrictEqual([{ fn: "get_notification_preferences", args: { p_user_id: USER_ID } }]);
    expect(state.invalidateCalls).toStrictEqual([]);
  });

  it("updateNotificationSettingsAction returns successVoid, passes settings under p_settings, invalidates the profile tag, revalidates /settings/notifications", async () => {
    const result = await updateNotificationSettingsAction({ email: true, push: false });

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.rpcCalls).toStrictEqual([
      { fn: "update_notification_settings", args: { p_user_id: USER_ID, p_settings: { email: true, push: false } } },
    ]);
    expect(state.invalidateCalls).toStrictEqual([PROFILE_TAG]);
    expect(state.revalidateCalls).toStrictEqual(["/settings/notifications"]);
  });

  it("updateCategoryChannelAction defaults frequency to 'instant' and forwards every rpc arg", async () => {
    const result = await updateCategoryChannelAction("reservations", "email", true);

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.rpcCalls).toStrictEqual([
      {
        fn: "update_notification_preference_channel",
        args: {
          p_user_id: USER_ID,
          p_category: "reservations",
          p_channel: "email",
          p_enabled: true,
          p_frequency: "instant",
        },
      },
    ]);
    expect(state.invalidateCalls).toStrictEqual([PROFILE_TAG]);
    expect(state.revalidateCalls).toStrictEqual(["/settings/notifications"]);
  });

  it("updateCategoryChannelAction honors an explicit frequency override", async () => {
    await updateCategoryChannelAction("listings", "push", false, "daily");

    expect(state.rpcCalls[0].args.p_frequency).toBe("daily");
    expect(state.rpcCalls[0].args.p_enabled).toBe(false);
  });
});

describe("notifications — validation (before auth; envelope VALIDATION_ERROR)", () => {
  it("markNotificationAsRead rejects an empty id with the fixed VALIDATION_ERROR message", async () => {
    const result = await markNotificationAsRead("");

    expect(result).toStrictEqual({
      success: false,
      error: { message: "Invalid notification ID", code: "VALIDATION_ERROR" },
    });
    expect(state.ops).toHaveLength(0);
    expect(state.getUserCalls).toBe(0);
  });

  it("markNotificationAsRead rejects a non-uuid id before consulting the session (validation runs first)", async () => {
    state.user = null;

    const result = await markNotificationAsRead("not-a-uuid");

    expect(result).toStrictEqual({
      success: false,
      error: { message: "Invalid notification ID", code: "VALIDATION_ERROR" },
    });
    expect(state.ops).toHaveLength(0);
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("deleteNotification rejects a null id and a non-uuid id identically, before auth", async () => {
    expect(await deleteNotification(null as never)).toStrictEqual({
      success: false,
      error: { message: "Invalid notification ID", code: "VALIDATION_ERROR" },
    });
    state.user = null;
    expect(await deleteNotification("abc")).toStrictEqual({
      success: false,
      error: { message: "Invalid notification ID", code: "VALIDATION_ERROR" },
    });
    expect(state.ops).toHaveLength(0);
  });

  it("updateNotificationPreferences rejects wrong-typed fields with the first zod issue's message", async () => {
    const result = await updateNotificationPreferences({ messages: "yes" } as never);

    expect(result.success).toBe(false);
    if (result.success) throw new Error("unreachable");
    expect(result.error.code).toBe("VALIDATION_ERROR");
    expect(result.error.message).toBe("Invalid input: expected boolean, received string");
    expect(state.ops).toHaveLength(0);
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("updateNotificationPreferences accepts an empty object (all three fields optional)", async () => {
    const result = await updateNotificationPreferences({});

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.ops.map((op) => `${op.table}:${op.op}`)).toStrictEqual(["profiles:select", "profiles:update"]);
    expect(state.ops[1].payload).toStrictEqual({ notification_preferences: {} });
  });
});

describe("notifications — auth boundary (unauthenticated -> exact rejection, no side effects)", () => {
  it("rejects every export with { success: false, error: { message: 'You must be logged in', code: 'UNAUTHORIZED' } } before any op", async () => {
    for (const [name, action] of allExports) {
      resetState();
      state.user = null;

      const result = await action();

      expect(result, name).toStrictEqual(UNAUTH_REJECTION);
      expect(state.getUserCalls, `${name} must consult the session`).toBe(1);
      expect(state.ops, `${name} must not touch the db`).toHaveLength(0);
      expect(state.rpcCalls, `${name} must not call rpc`).toHaveLength(0);
      expect(state.invalidateCalls, `${name} must not invalidate`).toHaveLength(0);
      expect(state.revalidateCalls, `${name} must not revalidate`).toHaveLength(0);
    }
  });

  it("a getUser ERROR with a user present still rejects (the guard tests error OR user) and discards the session error", async () => {
    state.userError = { message: "invalid claim: 'exp' must be a number" };

    const result = await markAllNotificationsAsRead();

    expect(result).toStrictEqual(UNAUTH_REJECTION);
    expect(state.ops).toHaveLength(0);
    expect(state.rpcCalls).toHaveLength(0);
  });

  it("no export consults admin-check on any path (there is no admin surface)", async () => {
    for (const [, action] of allExports) {
      resetState();
      await action();
      expect(state.adminCheckCalls).toBe(0);
    }
  });
});

describe("notifications — error paths (every export resolves, never rejects)", () => {
  it("table db failures surface the db message verbatim with code DATABASE_ERROR and never invalidate", async () => {
    // Uniform failing responder: every table op errors. (updateNotification-
    // Preferences ignores the failed profile select by design — its merge-from-{}
    // path is pinned in its own test below.)
    state.responder = () => ({ data: null, error: { message: "db down" } });
    const failingActions: Array<[string, () => Promise<unknown>]> = [
      ["markNotificationAsRead", () => markNotificationAsRead(NOTIF_ID)],
      ["markAllNotificationsAsRead", () => markAllNotificationsAsRead()],
      ["deleteNotification", () => deleteNotification(NOTIF_ID)],
      ["deleteReadNotifications", () => deleteReadNotifications()],
      ["updateNotificationPreferences", () => updateNotificationPreferences({ messages: true })],
    ];
    for (const [name, action] of failingActions) {
      state.responder = () => ({ data: null, error: { message: "db down" } });

      const result = await action();

      expect(result, name).toStrictEqual({ success: false, error: { message: "db down", code: "DATABASE_ERROR" } });
      expect(state.invalidateCalls, `${name} must not invalidate on error`).toHaveLength(0);
      expect(state.revalidateCalls, `${name} must not revalidate on error`).toHaveLength(0);
    }
  });

  it("a failing count select surfaces the db message with code DATABASE_ERROR", async () => {
    state.responder = () => ({ data: null, error: { message: "db down" } });

    const result = await getUnreadNotificationCount();

    expect(result).toStrictEqual({ success: false, error: { message: "db down", code: "DATABASE_ERROR" } });
    expect(state.invalidateCalls).toHaveLength(0);
  });

  it("rpc failures surface the rpc error verbatim with code DATABASE_ERROR and never invalidate", async () => {
    const failingActions: Array<[string, () => Promise<unknown>]> = [
      ["getFullNotificationPreferences", () => getFullNotificationPreferences()],
      ["updateNotificationSettingsAction", () => updateNotificationSettingsAction({ email: true })],
      ["updateCategoryChannelAction", () => updateCategoryChannelAction("reservations", "email", true)],
    ];
    for (const [name, action] of failingActions) {
      resetState();
      state.rpcError = { message: "rpc boom" };

      const result = await action();

      expect(result, name).toStrictEqual({ success: false, error: { message: "rpc boom", code: "DATABASE_ERROR" } });
      expect(state.invalidateCalls, `${name} must not invalidate on rpc error`).toHaveLength(0);
      expect(state.revalidateCalls, `${name} must not revalidate on rpc error`).toHaveLength(0);
    }
  });

  it("a createClient throw resolves the five table exports' FIXED catch messages with code UNKNOWN_ERROR", async () => {
    for (const [name, action, message] of fixedCatchActions) {
      resetState();
      state.createClientThrows = new Error("client blew up");

      const result = await action();

      expect(result, name).toStrictEqual({ success: false, error: { message, code: "UNKNOWN_ERROR" } });
      expect(state.ops, `${name} must not touch the db`).toHaveLength(0);
      expect(state.invalidateCalls).toHaveLength(0);
    }
  });

  it("a createClient throw forwards the thrown error's OWN message on the three rpc exports (asymmetry pinned as-is)", async () => {
    for (const [name, action] of forwardingCatchActions) {
      resetState();
      state.createClientThrows = new Error("client blew up");

      const result = await action();

      expect(result, name).toStrictEqual({
        success: false,
        error: { message: "client blew up", code: "UNKNOWN_ERROR" },
      });
    }
  });

  it("updateNotificationPreferences proceeds past a FAILED profile select (error ignored) merging from {}", async () => {
    state.responder = (call) =>
      call.op === "select" ? { data: null, error: { message: "select down" } } : { data: null, error: null };

    const result = await updateNotificationPreferences({ messages: true });

    expect(result).toStrictEqual({ success: true, data: undefined });
    expect(state.ops[1].payload).toStrictEqual({ notification_preferences: { messages: true } });
    expect(state.invalidateCalls).toStrictEqual([PROFILE_TAG]);
  });
});
