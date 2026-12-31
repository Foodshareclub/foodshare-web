/**
 * Token Manager Tests
 *
 * Covers the token lifecycle: expiry math, refresh decision, cooldown and
 * concurrency guards, event emission (including listener isolation), start/stop
 * interval behaviour, and logout clearing. The Supabase auth client is mocked
 * per test via mock.module before the module under test is imported.
 */

import { describe, expect, it, mock, beforeEach, afterEach, jest } from "bun:test";

// ---------------------------------------------------------------------------
// Mock state for @/lib/supabase/client
// ---------------------------------------------------------------------------

interface FakeSession {
  access_token: string;
  refresh_token: string;
  expires_at: number | null;
}

interface AuthState {
  session: FakeSession | null;
  user: { id: string } | null;
  refreshResult: { data: { session: FakeSession | null }; error: Error | null };
  refreshImpl: null | (() => Promise<unknown>);
  signOutCalls: number;
  authCallback: ((event: string, session: FakeSession | null) => void) | null;
}

const authState: AuthState = {
  session: null,
  user: null,
  refreshResult: { data: { session: null }, error: null },
  refreshImpl: null,
  signOutCalls: 0,
  authCallback: null,
};

function resetAuthState(): void {
  authState.session = null;
  authState.user = null;
  authState.refreshResult = { data: { session: null }, error: null };
  authState.refreshImpl = null;
  authState.signOutCalls = 0;
  authState.authCallback = null;
}

// Shared auth surface: tests may swap individual methods and must restore them
// (the suite runs under --randomize in test:order, so leakage is order-dependent).
const authApi = {
  getSession: async () => ({ data: { session: authState.session }, error: null }),
  getUser: async () => ({ data: { user: authState.user }, error: null }),
  refreshSession: () => {
    if (authState.refreshImpl) return authState.refreshImpl() as Promise<unknown>;
    return Promise.resolve(authState.refreshResult);
  },
  signOut: async () => {
    authState.signOutCalls += 1;
    authState.session = null;
    return { error: null };
  },
  onAuthStateChange: (cb: (event: string, session: FakeSession | null) => void) => {
    authState.authCallback = cb;
    return { data: { subscription: { unsubscribe: () => {} } } };
  },
};

mock.module("@/lib/supabase/client", () => ({
  supabase: { auth: authApi },
}));

// Import AFTER the module stub is registered.
const { TokenManager } = await import("@/lib/security/token-manager");

/** Swap one auth method for the duration of a test; restores on release. */
function withAuthMethod<K extends keyof typeof authApi>(key: K, replacement: (typeof authApi)[K]): () => void {
  const original = authApi[key];
  (authApi as Record<string, unknown>)[key] = replacement;
  return () => {
    (authApi as Record<string, unknown>)[key] = original;
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeSession(overrides: Partial<FakeSession> = {}): FakeSession {
  return {
    access_token: "access-1",
    refresh_token: "refresh-1",
    expires_at: Math.floor(Date.now() / 1000) + 3600, // +1h
    ...overrides,
  };
}

function freshManager(
  config: Parameters<typeof TokenManager.getInstance>[0] = {},
): ReturnType<typeof TokenManager.getInstance> {
  TokenManager.resetInstance();
  return TokenManager.getInstance(config);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("TokenManager", () => {
  beforeEach(() => {
    resetAuthState();
  });

  afterEach(() => {
    TokenManager.resetInstance();
    jest.useRealTimers();
  });

  // -------------------------------------------------------------------------
  // Singleton
  // -------------------------------------------------------------------------

  describe("singleton", () => {
    it("returns the same instance", () => {
      const a = freshManager();
      const b = TokenManager.getInstance();
      expect(a).toBe(b);
    });

    it("resetInstance stops the manager and allows a fresh one", () => {
      const a = freshManager();
      a.start();
      TokenManager.resetInstance();
      const b = TokenManager.getInstance();
      expect(b).not.toBe(a);
    });
  });

  // -------------------------------------------------------------------------
  // Session / token accessors
  // -------------------------------------------------------------------------

  describe("accessors", () => {
    it("getAccessToken returns the session access token", async () => {
      authState.session = makeSession({ access_token: "tok-abc" });
      const mgr = freshManager();
      expect(await mgr.getAccessToken()).toBe("tok-abc");
    });

    it("getAccessToken returns null without a session", async () => {
      const mgr = freshManager();
      expect(await mgr.getAccessToken()).toBeNull();
    });

    it("getUser returns the authenticated user", async () => {
      authState.user = { id: "user-1" };
      const mgr = freshManager();
      const user = await mgr.getUser();
      expect(user?.id).toBe("user-1");
    });

    it("getAuthHeader builds a Bearer header when a token exists", async () => {
      authState.session = makeSession({ access_token: "tok-xyz" });
      const mgr = freshManager();
      expect(await mgr.getAuthHeader()).toEqual({ Authorization: "Bearer tok-xyz" });
    });

    it("getAuthHeader returns an empty object without a token", async () => {
      const mgr = freshManager();
      expect(await mgr.getAuthHeader()).toEqual({});
    });
  });

  // -------------------------------------------------------------------------
  // getTokenInfo — expiry math
  // -------------------------------------------------------------------------

  describe("getTokenInfo", () => {
    it("returns null when there is no session", async () => {
      const mgr = freshManager();
      expect(await mgr.getTokenInfo()).toBeNull();
    });

    it("converts expires_at from seconds to milliseconds", async () => {
      const expiresAtSec = Math.floor(Date.now() / 1000) + 3600;
      authState.session = makeSession({ expires_at: expiresAtSec });
      const mgr = freshManager();
      const info = await mgr.getTokenInfo();
      expect(info?.expiresAt).toBe(expiresAtSec * 1000);
      expect(info?.expiresIn).toBeGreaterThan(0);
      expect(info?.isExpired).toBe(false);
      expect(info?.needsRefresh).toBe(false);
    });

    it("marks an expired session", async () => {
      authState.session = makeSession({ expires_at: Math.floor(Date.now() / 1000) - 10 });
      const mgr = freshManager();
      const info = await mgr.getTokenInfo();
      expect(info?.isExpired).toBe(true);
      expect(info?.expiresIn).toBeLessThanOrEqual(0);
      expect(info?.needsRefresh).toBe(true);
    });

    it("treats a null expires_at as expired (expiresAt 0)", async () => {
      authState.session = makeSession({ expires_at: null });
      const mgr = freshManager();
      const info = await mgr.getTokenInfo();
      expect(info?.expiresAt).toBe(0);
      expect(info?.isExpired).toBe(true);
    });

    it("flags needsRefresh inside the default 5-minute threshold", async () => {
      authState.session = makeSession({ expires_at: Math.floor(Date.now() / 1000) + 60 });
      const mgr = freshManager();
      const info = await mgr.getTokenInfo();
      expect(info?.isExpired).toBe(false);
      expect(info?.needsRefresh).toBe(true);
    });

    it("honours a custom refresh threshold", async () => {
      authState.session = makeSession({ expires_at: Math.floor(Date.now() / 1000) + 600 }); // +10 min
      const mgr = freshManager({ refreshThresholdMs: 30 * 60 * 1000 }); // 30 min threshold
      const info = await mgr.getTokenInfo();
      expect(info?.needsRefresh).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // refreshIfNeeded
  // -------------------------------------------------------------------------

  describe("refreshIfNeeded", () => {
    it("emits expire and reports session expired when there is no session", async () => {
      let expiredCalls = 0;
      const mgr = freshManager({ onSessionExpired: () => (expiredCalls += 1) });
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      expect(await mgr.refreshIfNeeded()).toBe(false);
      expect(events).toContain("expire");
      expect(expiredCalls).toBe(1);
    });

    it("returns true without refreshing when the token is healthy", async () => {
      authState.session = makeSession(); // +1h, outside threshold
      const mgr = freshManager();
      const refreshSpy = mock(() => Promise.resolve(authState.refreshResult));
      const restore = withAuthMethod("refreshSession", refreshSpy as unknown as typeof authApi.refreshSession);
      try {
        expect(await mgr.refreshIfNeeded()).toBe(true);
        expect(refreshSpy).not.toHaveBeenCalled();
      } finally {
        restore();
      }
    });

    it("refreshes when the token needs it", async () => {
      authState.session = makeSession({ expires_at: Math.floor(Date.now() / 1000) + 30 });
      authState.refreshResult = { data: { session: makeSession({ access_token: "rotated" }) }, error: null };
      const mgr = freshManager();
      expect(await mgr.refreshIfNeeded()).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // refresh — guards and outcomes
  // -------------------------------------------------------------------------

  describe("refresh", () => {
    it("returns true and emits a refresh event on success", async () => {
      const newSession = makeSession({ access_token: "new-tok" });
      authState.refreshResult = { data: { session: newSession }, error: null };
      const refreshedSessions: FakeSession[] = [];
      const mgr = freshManager({ onTokenRefresh: (s) => refreshedSessions.push(s as FakeSession) });
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      expect(await mgr.refresh()).toBe(true);
      expect(events).toContain("refresh");
      expect(refreshedSessions[0]?.access_token).toBe("new-tok");
    });

    it("blocks a second refresh while one is in flight", async () => {
      let resolveRefresh!: (v: unknown) => void;
      authState.refreshImpl = () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        });
      const mgr = freshManager();

      const first = mgr.refresh();
      // Second call while isRefreshing is true -> immediate false
      expect(await mgr.refresh()).toBe(false);

      resolveRefresh({ data: { session: makeSession() }, error: null });
      expect(await first).toBe(true);
    });

    it("enforces the 10-second cooldown between attempts", async () => {
      authState.refreshResult = { data: { session: makeSession() }, error: null };
      const mgr = freshManager();

      expect(await mgr.refresh()).toBe(true);
      // Immediately again: within cooldown -> false
      expect(await mgr.refresh()).toBe(false);
    });

    it("emits error and session-expired when refresh fails and no session remains", async () => {
      authState.refreshResult = { data: { session: null }, error: new Error("refresh rejected") };
      authState.session = null;
      const errors: Error[] = [];
      let expiredCalls = 0;
      const mgr = freshManager({
        onRefreshError: (e) => errors.push(e),
        onSessionExpired: () => (expiredCalls += 1),
      });
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      expect(await mgr.refresh()).toBe(false);
      expect(events).toContain("error");
      expect(events).toContain("expire");
      expect(errors).toHaveLength(1);
      expect(errors[0]?.message).toBe("refresh rejected");
      expect(expiredCalls).toBe(1);
    });

    it("emits error but NOT expire when a session still exists after failure", async () => {
      authState.refreshResult = { data: { session: null }, error: new Error("boom") };
      authState.session = makeSession(); // session still present
      let expiredCalls = 0;
      const mgr = freshManager({ onSessionExpired: () => (expiredCalls += 1) });
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      expect(await mgr.refresh()).toBe(false);
      expect(events).toContain("error");
      expect(events).not.toContain("expire");
      expect(expiredCalls).toBe(0);
    });

    it("throws-then-catches when refresh returns no session", async () => {
      authState.refreshResult = { data: { session: null }, error: null };
      authState.session = null;
      const errors: Error[] = [];
      const mgr = freshManager({ onRefreshError: (e) => errors.push(e) });

      expect(await mgr.refresh()).toBe(false);
      expect(errors[0]?.message).toBe("No session returned from refresh");
    });

    it("wraps non-Error throws in an Error", async () => {
      authState.refreshImpl = () => Promise.reject("string failure");
      authState.session = makeSession();
      const errors: Error[] = [];
      const mgr = freshManager({ onRefreshError: (e) => errors.push(e) });

      expect(await mgr.refresh()).toBe(false);
      expect(errors[0]).toBeInstanceOf(Error);
      expect(errors[0]?.message).toBe("string failure");
    });
  });

  // -------------------------------------------------------------------------
  // start / stop — interval + auth events
  // -------------------------------------------------------------------------

  describe("start/stop", () => {
    it("start is idempotent (single interval, single auth listener)", () => {
      jest.useFakeTimers();
      const mgr = freshManager({ checkIntervalMs: 1000 });
      mgr.start();
      mgr.start(); // no-op
      expect(authState.authCallback).not.toBeNull();
      jest.useRealTimers();
    });

    it("interval triggers refreshIfNeeded while autoRefresh is on", () => {
      jest.useFakeTimers();
      // Healthy session (+1h): every check is one getSession call, no refresh path.
      authState.session = makeSession();
      const getSessionSpy = mock(async () => ({ data: { session: authState.session }, error: null }));
      const restore = withAuthMethod("getSession", getSessionSpy as unknown as typeof authApi.getSession);
      try {
        const mgr = freshManager({ checkIntervalMs: 1000 });
        mgr.start();
        expect(getSessionSpy).toHaveBeenCalledTimes(1); // initial check
        jest.advanceTimersByTime(3500); // 3 interval ticks
        expect(getSessionSpy.mock.calls.length).toBeGreaterThanOrEqual(4);
      } finally {
        restore();
        jest.useRealTimers();
      }
    });

    it("interval does not refresh when autoRefresh is false", () => {
      jest.useFakeTimers();
      authState.session = makeSession();
      const getSessionSpy = mock(async () => ({ data: { session: authState.session }, error: null }));
      const restore = withAuthMethod("getSession", getSessionSpy as unknown as typeof authApi.getSession);
      try {
        const mgr = freshManager({ checkIntervalMs: 1000, autoRefresh: false });
        mgr.start();
        // The initial start() check ran exactly once...
        expect(getSessionSpy).toHaveBeenCalledTimes(1);
        // ...and the interval ticks added nothing (autoRefresh off).
        jest.advanceTimersByTime(3500);
        expect(getSessionSpy).toHaveBeenCalledTimes(1);
      } finally {
        restore();
        jest.useRealTimers();
      }
    });

    it("stop clears the interval", () => {
      jest.useFakeTimers();
      authState.session = makeSession();
      const getSessionSpy = mock(async () => ({ data: { session: authState.session }, error: null }));
      const restore = withAuthMethod("getSession", getSessionSpy as unknown as typeof authApi.getSession);
      try {
        const mgr = freshManager({ checkIntervalMs: 1000 });
        mgr.start();
        mgr.stop();
        expect(getSessionSpy).toHaveBeenCalledTimes(1); // initial check only
        jest.advanceTimersByTime(5000);
        // No interval ticks after stop(): count frozen.
        expect(getSessionSpy).toHaveBeenCalledTimes(1);
      } finally {
        restore();
        jest.useRealTimers();
      }
    });

    it("emits refresh on TOKEN_REFRESHED auth event", () => {
      const mgr = freshManager();
      mgr.start();
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      authState.authCallback?.("TOKEN_REFRESHED", makeSession());
      expect(events).toContain("refresh");
    });

    it("emits expire on SIGNED_OUT auth event", () => {
      const mgr = freshManager();
      mgr.start();
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      authState.authCallback?.("SIGNED_OUT", null);
      expect(events).toContain("expire");
    });

    it("ignores other auth events", () => {
      const mgr = freshManager();
      mgr.start();
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      authState.authCallback?.("SIGNED_IN", makeSession());
      authState.authCallback?.("TOKEN_REFRESHED", null); // no session -> no event
      expect(events).toHaveLength(0);
    });
  });

  // -------------------------------------------------------------------------
  // Event listener management
  // -------------------------------------------------------------------------

  describe("onTokenEvent", () => {
    it("unsubscribe removes the listener", async () => {
      authState.refreshResult = { data: { session: makeSession() }, error: null };
      const mgr = freshManager();
      const events: string[] = [];
      const unsub = mgr.onTokenEvent((e) => events.push(e.type));

      await mgr.refresh();
      expect(events).toContain("refresh");

      events.length = 0;
      unsub();
      await mgr.refresh();
      expect(events).toHaveLength(0);
    });

    it("a throwing listener does not break other listeners", async () => {
      authState.refreshResult = { data: { session: makeSession() }, error: null };
      const originalError = console.error;
      console.error = () => {};
      try {
        const mgr = freshManager();
        const events: string[] = [];
        mgr.onTokenEvent(() => {
          throw new Error("listener boom");
        });
        mgr.onTokenEvent((e) => events.push(e.type));

        expect(await mgr.refresh()).toBe(true);
        expect(events).toContain("refresh");
      } finally {
        console.error = originalError;
      }
    });
  });

  // -------------------------------------------------------------------------
  // Logout
  // -------------------------------------------------------------------------

  describe("clearTokens", () => {
    it("signs out and emits expire", async () => {
      authState.session = makeSession();
      const mgr = freshManager();
      const events: string[] = [];
      mgr.onTokenEvent((e) => events.push(e.type));

      await mgr.clearTokens();
      expect(authState.signOutCalls).toBe(1);
      expect(authState.session).toBeNull();
      expect(events).toContain("expire");
    });
  });
});
