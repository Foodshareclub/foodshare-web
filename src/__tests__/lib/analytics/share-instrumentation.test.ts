/**
 * Unit contract for share instrumentation (card t_56ccb0ae).
 *
 * Covers the client-side half the DB contract cannot: the analytics-consent
 * gate (withdrawn ⇒ emits nothing), the lazy once-per-user mint memoization
 * and failure-retry, the ref URL builder, and the plan-taxonomy payload
 * shapes. The supabase client is mocked; the real table shape and RLS are
 * proven by scripts/test-share-instrumentation-db.ts.
 */
import { beforeEach, describe, expect, mock, test } from "bun:test";

interface FakeResponse {
  data?: unknown;
  error?: unknown;
}

const rpcCalls: string[] = [];
let rpcResponse: FakeResponse = { data: null, error: null };
let rpcReject = false;
const insertCalls: Array<Record<string, unknown>> = [];
let insertError: unknown = null;
let sessionUser: { id: string } | null = null;

mock.module("@/lib/supabase/client", () => ({
  supabase: {
    rpc: (name: string) => {
      rpcCalls.push(name);
      if (rpcReject) return Promise.reject(new Error("offline"));
      return Promise.resolve(rpcResponse);
    },
    auth: {
      getSession: () => Promise.resolve({ data: { session: sessionUser ? { user: sessionUser } : null } }),
    },
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        if (table !== "user_events") throw new Error(`unexpected table ${table}`);
        insertCalls.push(row);
        return Promise.resolve({ error: insertError });
      },
    }),
  },
  createClient: () => ({}),
  isStorageHealthy: true,
}));

const {
  buildShareEventData,
  emitShareEvent,
  hasAnalyticsConsent,
  mintReferralCode,
  resetShareInstrumentationCache,
  trackShareCompleted,
  trackShareInitiated,
  withReferralParam,
} = await import("@/lib/analytics/share-instrumentation");

const CONSENT_KEY = "***";

function setConsent(state: unknown | null): void {
  if (state === null) window.localStorage.removeItem(CONSENT_KEY);
  else window.localStorage.setItem(CONSENT_KEY, JSON.stringify(state));
}

const granted = { purposes: { analytics: true }, withdrawnAt: null };
const withdrawn = { purposes: { analytics: true }, withdrawnAt: "2026-12-01T00:00:00.000Z" };
const analyticsOff = { purposes: { analytics: false }, withdrawnAt: null };

beforeEach(() => {
  rpcCalls.length = 0;
  insertCalls.length = 0;
  rpcResponse = { data: null, error: null };
  rpcReject = false;
  insertError = null;
  sessionUser = null;
  window.localStorage.clear();
  resetShareInstrumentationCache();
});

describe("hasAnalyticsConsent", () => {
  test("no consent state is no consent", () => {
    expect(hasAnalyticsConsent()).toBe(false);
  });

  test("analytics granted and not withdrawn is consent", () => {
    setConsent(granted);
    expect(hasAnalyticsConsent()).toBe(true);
  });

  test("a later withdrawal stamp withdraws consent", () => {
    setConsent(withdrawn);
    expect(hasAnalyticsConsent()).toBe(false);
  });

  test("analytics purpose off is no consent even without withdrawal", () => {
    setConsent(analyticsOff);
    expect(hasAnalyticsConsent()).toBe(false);
  });

  test("malformed stored state is no consent", () => {
    window.localStorage.setItem(CONSENT_KEY, "{not json");
    expect(hasAnalyticsConsent()).toBe(false);
    window.localStorage.setItem(CONSENT_KEY, '"a string"');
    expect(hasAnalyticsConsent()).toBe(false);
  });
});

describe("withReferralParam", () => {
  test("a null code leaves the URL untouched", () => {
    expect(withReferralParam("https://foodshare.club/food/1", null)).toBe("https://foodshare.club/food/1");
    expect(withReferralParam("https://foodshare.club/food/1", "")).toBe("https://foodshare.club/food/1");
  });

  test("appends ?ref= when the URL has no query", () => {
    expect(withReferralParam("https://foodshare.club/food/1", "ABC")).toBe("https://foodshare.club/food/1?ref=ABC");
  });

  test("appends &ref= when the URL already carries a query", () => {
    expect(withReferralParam("https://foodshare.club/food/1?utm=x", "ABC")).toBe(
      "https://foodshare.club/food/1?utm=x&ref=ABC",
    );
  });
});

describe("buildShareEventData", () => {
  test("share_initiated carries channel_hint and never channel", () => {
    const data = buildShareEventData({
      target: { targetType: "post", targetId: "42" },
      channelHint: "clipboard",
    });
    expect(data).toEqual({ target_type: "post", target_id: "42", channel_hint: "clipboard", variant: "default" });
  });

  test("share_completed carries channel and never channel_hint", () => {
    const data = buildShareEventData({
      target: { targetType: "challenge", targetId: "7" },
      channel: "whatsapp",
      ref: "ABC",
    });
    expect(data).toEqual({
      target_type: "challenge",
      target_id: "7",
      channel: "whatsapp",
      variant: "default",
      ref: "ABC",
    });
  });

  test("ref is omitted when no code exists", () => {
    const data = buildShareEventData({
      target: { targetType: "listing", targetId: "9" },
      channel: "native",
      ref: null,
    });
    expect("ref" in data).toBe(false);
  });
});

describe("mintReferralCode", () => {
  test("memoizes: the RPC fires once per page session", async () => {
    rpcResponse = { data: "CODE123", error: null };
    const first = await mintReferralCode();
    const second = await mintReferralCode();
    expect(first).toBe("CODE123");
    expect(second).toBe("CODE123");
    expect(rpcCalls).toEqual(["mint_referral_code"]);
  });

  test("concurrent calls share one in-flight RPC", async () => {
    rpcResponse = { data: "CODE123", error: null };
    const [a, b] = await Promise.all([mintReferralCode(), mintReferralCode()]);
    expect(a).toBe("CODE123");
    expect(b).toBe("CODE123");
    expect(rpcCalls).toHaveLength(1);
  });

  test("failures are not cached: the next share retries", async () => {
    rpcResponse = { data: null, error: { message: "function not found" } };
    expect(await mintReferralCode()).toBeNull();
    rpcResponse = { data: "CODE456", error: null };
    expect(await mintReferralCode()).toBe("CODE456");
    expect(rpcCalls).toHaveLength(2);
  });

  test("a thrown RPC degrades to null", async () => {
    rpcReject = true;
    expect(await mintReferralCode()).toBeNull();
    rpcReject = false;
  });
});

describe("emitShareEvent", () => {
  const target = { targetType: "post", targetId: "42" } as const;
  const payload = buildShareEventData({ target, channelHint: "native" });

  test("withdrawn consent emits nothing", async () => {
    setConsent(withdrawn);
    sessionUser = { id: "u1" };
    expect(await emitShareEvent("share_initiated", payload)).toBe(false);
    expect(insertCalls).toHaveLength(0);
  });

  test("no consent state emits nothing", async () => {
    sessionUser = { id: "u1" };
    expect(await emitShareEvent("share_completed", payload)).toBe(false);
    expect(insertCalls).toHaveLength(0);
  });

  test("granted consent with a session inserts the owner row", async () => {
    setConsent(granted);
    sessionUser = { id: "u1" };
    expect(await emitShareEvent("share_initiated", payload)).toBe(true);
    expect(insertCalls).toEqual([{ user_id: "u1", event_type: "share_initiated", event_data: payload }]);
  });

  test("granted consent without a session inserts nothing", async () => {
    setConsent(granted);
    sessionUser = null;
    expect(await emitShareEvent("share_initiated", payload)).toBe(false);
    expect(insertCalls).toHaveLength(0);
  });

  test("insert errors are swallowed (best-effort contract)", async () => {
    setConsent(granted);
    sessionUser = { id: "u1" };
    insertError = { message: "no partition of relation user_events found for row" };
    expect(await emitShareEvent("share_initiated", payload)).toBe(false);
    expect(insertCalls).toHaveLength(1);
  });
});

describe("track helpers", () => {
  test("a null target is a no-op", () => {
    trackShareInitiated(null, "native", "CODE");
    trackShareCompleted(null, "native", "CODE");
    expect(insertCalls).toHaveLength(0);
  });

  test("granted consent fires both events with taxonomy payloads", async () => {
    setConsent(granted);
    sessionUser = { id: "u1" };
    trackShareInitiated({ targetType: "challenge", targetId: "7" }, "link", "CODE");
    trackShareCompleted({ targetType: "challenge", targetId: "7" }, "twitter", "CODE");
    // Fire-and-forget: let the void promises settle.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(insertCalls).toHaveLength(2);
    expect(insertCalls[0]).toMatchObject({ event_type: "share_initiated" });
    expect(insertCalls[1]).toMatchObject({ event_type: "share_completed" });
    expect((insertCalls[0] as { event_data: Record<string, unknown> }).event_data).toMatchObject({
      target_type: "challenge",
      target_id: "7",
      channel_hint: "link",
      variant: "default",
      ref: "CODE",
    });
    expect((insertCalls[1] as { event_data: Record<string, unknown> }).event_data).toMatchObject({
      channel: "twitter",
      variant: "default",
      ref: "CODE",
    });
  });
});
