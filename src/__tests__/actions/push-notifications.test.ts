/**
 * Contract tests for the push-notifications action envelope
 * (src/app/actions/push-notifications.ts).
 *
 * The coverage-gap analysis (25/36 actions test-referenced) flagged this module.
 * Its actual contract, pinned here:
 *
 *  - envelope: the sync actions resolve to SendPushResult — on success exactly
 *    { success: true, sent, failed } (the edge counters pass through verbatim;
 *    a body without them yields the keys with undefined values); on failure
 *    exactly { success: false, error: string }. The async actions resolve to
 *    { triggered: boolean } — exactly one key, no error field on any path.
 *  - auth: sendPushNotification and broadcastPushNotification gate on
 *    supabase.auth.getUser() (no user -> { success: false, error:
 *    "Unauthorized" }) and THEN checkUserIsAdmin(user.id) (not admin ->
 *    { success: false, error: "Admin access required" }); the admin check is
 *    never reached without a user, and no fetch/trigger fires on either gate.
 *    broadcastPushNotificationAsync gates the same way but its failure
 *    envelope is { triggered: false } — no error string. sendPushNotification-
 *    Async has NO auth gate at all (spy below fails if one is ever added
 *    without a deliberate contract change).
 *  - double auth on broadcast: broadcastPushNotification delegates to
 *    sendPushNotification, which re-runs createClient/getUser/checkUserIsAdmin
 *    — the success path authenticates TWICE (2 createClient, 2 getUser, 2
 *    admin checks), pinned here so a future refactor that caches the session
 *    is a deliberate contract change.
 *  - schema: there is NO input validation — malformed payloads/userIds pass
 *    through to the edge/trigger verbatim (pinned); the only shaping is the
 *    broadcast token dedup: device_tokens is queried with select("profile_id")
 *    .eq("platform", "web") and the profile_ids are deduped through a Set
 *    (insertion order preserved) before delegation. Empty/null tokens resolve
 *    { success: true, sent: 0, failed: 0 } WITHOUT any fetch.
 *  - edge call: fetch POSTs to ${NEXT_PUBLIC_SUPABASE_URL}/functions/v1/
 *    send-push-notification with Content-Type application/json and
 *    Authorization Bearer <service role key>; the body is exactly
 *    { user_ids, platforms?, payload } — platforms is dropped from the
 *    serialized body when omitted (JSON.stringify drops undefined).
 *  - error paths: a non-ok edge response yields { success: false, error }
 *    with the body's error string, or "Failed to send notification" when the
 *    body carries none; a fetch rejection yields { success: false, error:
 *    <message> } and logs via console.error; a trigger rejection yields
 *    { triggered: false } and logs via console.error. The envelope is always
 *    produced — no action rejects on a downstream failure.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

interface PushPayload {
  type: string;
  title: string;
  body: string;
  icon?: string;
  image?: string;
  url?: string;
  tag?: string;
  data?: Record<string, string>;
}

interface SendPushResult {
  success: boolean;
  sent?: number;
  failed?: number;
  error?: string;
}

interface AsyncResult {
  triggered: boolean;
}

interface TableQueryRecord {
  table: string;
  select: string;
  eq: Array<[string, unknown]>;
}

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

const state = {
  createClientCalls: 0,
  getUserCalls: 0,
  getUserResult: { data: { user: null as { id: string } | null }, error: null },
  adminCalls: [] as string[],
  adminIsAdmin: true,
  tableQueries: [] as TableQueryRecord[],
  deviceTokensResult: { data: null as Array<{ profile_id: string }> | null, error: null },
  fetchCalls: [] as FetchCall[],
  fetchResponse: { ok: true, json: { sent: 2, failed: 0 } as Record<string, unknown> },
  fetchThrows: null as Error | null,
  triggerCalls: [] as Array<{ task: "send" | "broadcast"; payload: Record<string, unknown> }>,
  triggerThrows: null as Error | null,
  consoleErrors: [] as unknown[][],
};

mock.module("@/lib/supabase/server", () => ({
  createClient: async () => {
    state.createClientCalls += 1;
    return {
      auth: {
        getUser: () => {
          state.getUserCalls += 1;
          return Promise.resolve(state.getUserResult);
        },
      },
      from: (table: string) => {
        const record: TableQueryRecord = { table, select: "", eq: [] };
        state.tableQueries.push(record);
        const builder = {
          select: (cols: string) => {
            record.select = cols;
            return builder;
          },
          eq: (col: string, val: unknown) => {
            record.eq.push([col, val]);
            return builder;
          },
          then: (resolve: (v: { data: unknown; error: unknown }) => void, reject: (e: unknown) => void) => {
            Promise.resolve(state.deviceTokensResult).then(resolve, reject);
          },
        };
        return builder;
      },
    };
  },
}));

mock.module("@/lib/data/admin-check", () => ({
  checkUserIsAdmin: async (userId: string) => {
    state.adminCalls.push(userId);
    return { isAdmin: state.adminIsAdmin, isSuperAdmin: false, roles: [], userId };
  },
}));

mock.module("@/trigger/push-notifications", () => {
  const makeTrigger = (task: "send" | "broadcast") => ({
    trigger: async (payload: Record<string, unknown>) => {
      state.triggerCalls.push({ task, payload });
      if (state.triggerThrows) {
        throw state.triggerThrows;
      }
      return { ok: true };
    },
  });
  return {
    sendPushTask: makeTrigger("send"),
    broadcastPushTask: makeTrigger("broadcast"),
  };
});

const { sendPushNotification, broadcastPushNotification, sendPushNotificationAsync, broadcastPushNotificationAsync } =
  await import("@/app/actions/push-notifications");

const realFetch = globalThis.fetch;
const realConsoleError = console.error;

function installCapturingFetch(): void {
  globalThis.fetch = mock(async (url: string | URL | Request, init?: RequestInit) => {
    state.fetchCalls.push({
      url: String(url),
      method: String(init?.method ?? "GET"),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
    });
    if (state.fetchThrows) {
      throw state.fetchThrows;
    }
    const { ok, json } = state.fetchResponse;
    return {
      ok,
      json: async () => json,
    };
  }) as unknown as typeof globalThis.fetch;
}

const samplePayload: PushPayload = {
  type: "announcement",
  title: "Weekly roundup",
  body: "See what is fresh near you.",
  url: "https://example.org/feed",
};

beforeEach(() => {
  state.createClientCalls = 0;
  state.getUserCalls = 0;
  state.getUserResult = { data: { user: null }, error: null };
  state.adminCalls = [];
  state.adminIsAdmin = true;
  state.tableQueries = [];
  state.deviceTokensResult = { data: null, error: null };
  state.fetchCalls = [];
  state.fetchResponse = { ok: true, json: { sent: 2, failed: 0 } };
  state.fetchThrows = null;
  state.triggerCalls = [];
  state.triggerThrows = null;
  state.consoleErrors = [];
  console.error = (...args: unknown[]) => {
    state.consoleErrors.push(args);
  };
  installCapturingFetch();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-s...cret";
});

afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realConsoleError;
});

function adminUser(): void {
  state.getUserResult = { data: { user: { id: "admin-1" } }, error: null };
}

describe("push-notifications — sendPushNotification (auth gates + edge envelope)", () => {
  it("resolves the exact success envelope with the edge counters and the exact edge call", async () => {
    adminUser();
    const result: SendPushResult = await sendPushNotification(["u-1", "u-2"], samplePayload, ["web"]);
    expect(Object.keys(result)).toEqual(["success", "sent", "failed"]);
    expect(result).toEqual({ success: true, sent: 2, failed: 0 });
    expect(state.fetchCalls).toHaveLength(1);
    const call = state.fetchCalls[0];
    expect(call.url).toBe("https://test.supabase.co/functions/v1/send-push-notification");
    expect(call.method).toBe("POST");
    expect(call.headers["Content-Type"]).toBe("application/json");
    expect(call.headers.Authorization).toBe(`Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`);
    expect(call.body).toEqual({ user_ids: ["u-1", "u-2"], platforms: ["web"], payload: samplePayload });
    expect(state.adminCalls).toEqual(["admin-1"]);
  });

  it("drops platforms from the serialized body when omitted (JSON.stringify drops undefined)", async () => {
    adminUser();
    await sendPushNotification(["u-1"], samplePayload);
    expect(Object.keys(state.fetchCalls[0].body)).toEqual(["user_ids", "payload"]);
  });

  it("rejects a caller without a session with the exact Unauthorized envelope", async () => {
    const result = await sendPushNotification(["u-1"], samplePayload);
    expect(Object.keys(result)).toEqual(["success", "error"]);
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(state.adminCalls).toHaveLength(0);
    expect(state.fetchCalls).toHaveLength(0);
  });

  it("rejects a signed-in non-admin with the exact Admin access required envelope", async () => {
    adminUser();
    state.adminIsAdmin = false;
    const result = await sendPushNotification(["u-1"], samplePayload);
    expect(Object.keys(result)).toEqual(["success", "error"]);
    expect(result).toEqual({ success: false, error: "Admin access required" });
    expect(state.adminCalls).toEqual(["admin-1"]);
    expect(state.fetchCalls).toHaveLength(0);
  });

  it("surfaces the edge error body on a non-ok response", async () => {
    adminUser();
    state.fetchResponse = { ok: false, json: { error: "rate limited" } };
    const result = await sendPushNotification(["u-1"], samplePayload);
    expect(result).toEqual({ success: false, error: "rate limited" });
  });

  it("falls back to the fixed message when a non-ok edge body carries no error", async () => {
    adminUser();
    state.fetchResponse = { ok: false, json: {} };
    const result = await sendPushNotification(["u-1"], samplePayload);
    expect(result).toEqual({ success: false, error: "Failed to send notification" });
  });

  it("maps a fetch rejection to the error envelope and logs via console.error", async () => {
    adminUser();
    state.fetchThrows = new Error("socket hang up");
    const result = await sendPushNotification(["u-1"], samplePayload);
    expect(result).toEqual({ success: false, error: "socket hang up" });
    expect(state.consoleErrors).toHaveLength(1);
    expect(state.consoleErrors[0][0]).toBe("Push notification error:");
  });

  it("keeps the sent/failed keys (undefined values) when the ok edge body omits them", async () => {
    adminUser();
    state.fetchResponse = { ok: true, json: {} };
    const result = await sendPushNotification(["u-1"], samplePayload);
    expect(Object.keys(result)).toEqual(["success", "sent", "failed"]);
    expect(result.success).toBe(true);
    expect(result.sent).toBeUndefined();
    expect(result.failed).toBeUndefined();
  });

  it("has no input validation: malformed payloads and userIds pass through to the edge verbatim", async () => {
    adminUser();
    const malformed = { type: 42 } as unknown as PushPayload;
    const result = await sendPushNotification(["u-1", null as unknown as string], malformed);
    expect(result.success).toBe(true);
    expect(state.fetchCalls[0].body).toEqual({ user_ids: ["u-1", null], payload: { type: 42 } });
  });
});

describe("push-notifications — broadcastPushNotification (token query, dedup, delegation)", () => {
  it("queries device_tokens for web profile_ids and dedups them through a Set", async () => {
    adminUser();
    state.deviceTokensResult = {
      data: [{ profile_id: "u-2" }, { profile_id: "u-1" }, { profile_id: "u-2" }],
      error: null,
    };
    const result = await broadcastPushNotification(samplePayload);
    expect(result).toEqual({ success: true, sent: 2, failed: 0 });
    expect(state.tableQueries).toHaveLength(1);
    expect(state.tableQueries[0].table).toBe("device_tokens");
    expect(state.tableQueries[0].select).toBe("profile_id");
    expect(state.tableQueries[0].eq).toEqual([["platform", "web"]]);
    expect(state.fetchCalls[0].body.user_ids).toEqual(["u-2", "u-1"]);
  });

  it("re-authenticates through the delegated sendPushNotification (two full auth rounds)", async () => {
    adminUser();
    state.deviceTokensResult = { data: [{ profile_id: "u-1" }], error: null };
    await broadcastPushNotification(samplePayload);
    expect(state.createClientCalls).toBe(2);
    expect(state.getUserCalls).toBe(2);
    expect(state.adminCalls).toEqual(["admin-1", "admin-1"]);
  });

  it("omits platforms from the delegated edge body (delegation passes none)", async () => {
    adminUser();
    state.deviceTokensResult = { data: [{ profile_id: "u-1" }], error: null };
    await broadcastPushNotification(samplePayload);
    expect(Object.keys(state.fetchCalls[0].body)).toEqual(["user_ids", "payload"]);
  });

  it("resolves the zero envelope without any fetch on an empty token list", async () => {
    adminUser();
    state.deviceTokensResult = { data: [], error: null };
    const result = await broadcastPushNotification(samplePayload);
    expect(Object.keys(result)).toEqual(["success", "sent", "failed"]);
    expect(result).toEqual({ success: true, sent: 0, failed: 0 });
    expect(state.fetchCalls).toHaveLength(0);
  });

  it("resolves the zero envelope on null tokens", async () => {
    adminUser();
    state.deviceTokensResult = { data: null, error: null };
    const result = await broadcastPushNotification(samplePayload);
    expect(result).toEqual({ success: true, sent: 0, failed: 0 });
    expect(state.fetchCalls).toHaveLength(0);
  });

  it("rejects a caller without a session before touching the token table", async () => {
    const result = await broadcastPushNotification(samplePayload);
    expect(result).toEqual({ success: false, error: "Unauthorized" });
    expect(state.adminCalls).toHaveLength(0);
    expect(state.tableQueries).toHaveLength(0);
    expect(state.fetchCalls).toHaveLength(0);
  });

  it("rejects a signed-in non-admin before touching the token table", async () => {
    adminUser();
    state.adminIsAdmin = false;
    const result = await broadcastPushNotification(samplePayload);
    expect(result).toEqual({ success: false, error: "Admin access required" });
    expect(state.tableQueries).toHaveLength(0);
    expect(state.fetchCalls).toHaveLength(0);
  });
});

describe("push-notifications — sendPushNotificationAsync (no auth gate, trigger envelope)", () => {
  it("triggers the send task with the exact payload and resolves { triggered: true }", async () => {
    const result: AsyncResult = await sendPushNotificationAsync("u-1", "Title", "Body", { a: "b" });
    expect(Object.keys(result)).toEqual(["triggered"]);
    expect(result).toEqual({ triggered: true });
    expect(state.triggerCalls).toHaveLength(1);
    expect(state.triggerCalls[0].task).toBe("send");
    expect(state.triggerCalls[0].payload).toStrictEqual({
      userId: "u-1",
      title: "Title",
      body: "Body",
      data: { a: "b" },
    });
  });

  it("keeps the data key (undefined) in the trigger payload when omitted", async () => {
    await sendPushNotificationAsync("u-1", "Title", "Body");
    expect(state.triggerCalls[0].payload).toStrictEqual({
      userId: "u-1",
      title: "Title",
      body: "Body",
      data: undefined,
    });
  });

  it("has NO auth gate: no client, no session, no admin check", async () => {
    await sendPushNotificationAsync("u-1", "Title", "Body");
    expect(state.createClientCalls).toBe(0);
    expect(state.getUserCalls).toBe(0);
    expect(state.adminCalls).toHaveLength(0);
    expect(state.fetchCalls).toHaveLength(0);
  });

  it("maps a trigger rejection to { triggered: false } and logs via console.error", async () => {
    state.triggerThrows = new Error("queue down");
    const result = await sendPushNotificationAsync("u-1", "Title", "Body");
    expect(Object.keys(result)).toEqual(["triggered"]);
    expect(result).toEqual({ triggered: false });
    expect(state.consoleErrors).toHaveLength(1);
    expect(state.consoleErrors[0][0]).toBe("[sendPushNotificationAsync] Failed to queue:");
  });

  it("has no input validation: malformed arguments pass through to the trigger verbatim", async () => {
    await sendPushNotificationAsync(42 as unknown as string, null as unknown as string, undefined as unknown as string);
    expect(state.triggerCalls[0].payload).toStrictEqual({
      userId: 42,
      title: null,
      body: undefined,
      data: undefined,
    });
  });
});

describe("push-notifications — broadcastPushNotificationAsync (auth gates without error strings)", () => {
  it("triggers the broadcast task with the exact payload and resolves { triggered: true }", async () => {
    adminUser();
    const result: AsyncResult = await broadcastPushNotificationAsync(["u-1", "u-2"], "Title", "Body", { a: "b" });
    expect(Object.keys(result)).toEqual(["triggered"]);
    expect(result).toEqual({ triggered: true });
    expect(state.triggerCalls).toHaveLength(1);
    expect(state.triggerCalls[0].task).toBe("broadcast");
    expect(state.triggerCalls[0].payload).toStrictEqual({
      userIds: ["u-1", "u-2"],
      title: "Title",
      body: "Body",
      data: { a: "b" },
    });
    expect(state.adminCalls).toEqual(["admin-1"]);
  });

  it("rejects a caller without a session with { triggered: false } — no error field", async () => {
    const result = await broadcastPushNotificationAsync(["u-1"], "Title", "Body");
    expect(Object.keys(result)).toEqual(["triggered"]);
    expect(result).toEqual({ triggered: false });
    expect(state.adminCalls).toHaveLength(0);
    expect(state.triggerCalls).toHaveLength(0);
  });

  it("rejects a signed-in non-admin with { triggered: false }", async () => {
    adminUser();
    state.adminIsAdmin = false;
    const result = await broadcastPushNotificationAsync(["u-1"], "Title", "Body");
    expect(result).toEqual({ triggered: false });
    expect(state.triggerCalls).toHaveLength(0);
  });

  it("maps a trigger rejection to { triggered: false } and logs via console.error", async () => {
    adminUser();
    state.triggerThrows = new Error("queue down");
    const result = await broadcastPushNotificationAsync(["u-1"], "Title", "Body");
    expect(result).toEqual({ triggered: false });
    expect(state.consoleErrors).toHaveLength(1);
    expect(state.consoleErrors[0][0]).toBe("[broadcastPushNotificationAsync] Failed to queue:");
  });

  it("has no input validation: malformed userIds pass through to the trigger verbatim", async () => {
    adminUser();
    await broadcastPushNotificationAsync([null] as unknown as string[], "Title", "Body");
    expect(state.triggerCalls[0].payload.userIds).toEqual([null]);
  });
});
