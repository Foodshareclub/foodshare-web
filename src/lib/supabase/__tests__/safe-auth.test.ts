/**
 * Unit tests for safe-auth.ts — the fail-soft auth wrappers.
 *
 * Coverage per card scope: error mapping (auth error -> null/false),
 * exception branches (throw -> null/false), profile degradation
 * (no token/credential leak when the profile fetch fails), and the
 * database-availability probe.
 *
 * The module is mocked at the boundary (createClient + admin-check) so
 * every branch — success, error object, and thrown exception — is
 * exercised deterministically without a Supabase instance.
 */

import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";
import type { Session, User } from "@supabase/supabase-js";

const mockState = {
  session: null as unknown,
  user: null as unknown,
  profile: null as unknown,
  authError: null as unknown,
  throwAuthError: false,
  profileThrow: false,
  profileError: null as unknown,
  dbError: null as unknown,
  dbThrow: false,
  createClientThrow: false,
  adminAuthThrow: false,
  isAdmin: false,
};

const resetState = () => {
  mockState.session = null;
  mockState.user = null;
  mockState.profile = null;
  mockState.authError = null;
  mockState.throwAuthError = false;
  mockState.profileThrow = false;
  mockState.profileError = null;
  mockState.dbError = null;
  mockState.dbThrow = false;
  mockState.createClientThrow = false;
  mockState.adminAuthThrow = false;
  mockState.isAdmin = false;
};

const createMockSupabaseClient = () => {
  const profilesQuery = {
    select: mock(() => ({
      limit: mock(async () => {
        if (mockState.dbThrow) throw new Error("DB connection lost");
        return {
          data: mockState.dbError ? null : [{ id: "row-1" }],
          error: mockState.dbError,
        };
      }),
      eq: mock(() => ({
        single: mock(async () => {
          if (mockState.profileThrow) throw new Error("profiles table unavailable");
          return {
            data: mockState.profile,
            error: mockState.profileError,
          };
        }),
      })),
    })),
  };

  return {
    auth: {
      getSession: mock(async () => {
        if (mockState.throwAuthError) throw new Error("Auth service unreachable");
        return { data: { session: mockState.session }, error: mockState.authError };
      }),
      getUser: mock(async () => {
        if (mockState.throwAuthError) throw new Error("Auth service unreachable");
        return { data: { user: mockState.user }, error: mockState.authError };
      }),
    },
    from: mock((table: string) => {
      if (table === "profiles") return profilesQuery;
      return { select: mock(() => ({ limit: mock(async () => ({ data: [], error: null })) })) };
    }),
  };
};

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    if (mockState.createClientThrow) throw new Error("Client bootstrap failed");
    return createMockSupabaseClient();
  }),
}));

mock.module("@/lib/data/admin-check", () => ({
  getAdminAuth: mock(async () => {
    if (mockState.adminAuthThrow) throw new Error("Admin lookup failed");
    return {
      isAdmin: mockState.isAdmin,
      isSuperAdmin: false,
      roles: mockState.isAdmin ? ["admin"] : [],
      userId: (mockState.user as { id?: string } | null)?.id ?? null,
    };
  }),
}));

import {
  safeCheckIsAdmin,
  safeGetSession,
  safeGetUser,
  safeGetUserWithProfile,
  isDatabaseAvailable,
} from "../safe-auth";

describe("safe-auth", () => {
  beforeEach(() => {
    resetState();
  });

  afterEach(() => {
    resetState();
  });

  describe("safeGetSession", () => {
    it("returns the session on success", async () => {
      mockState.session = {
        access_token: "session-token",
        refresh_token: "refresh-token",
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
        token_type: "bearer",
        user: { id: "user-1" },
      };
      const session = await safeGetSession();
      expect(session).toEqual(mockState.session as Session | null);
    });

    it("maps an auth error to null (error mapping)", async () => {
      mockState.authError = { message: "Invalid session" };
      const session = await safeGetSession();
      expect(session).toBeNull();
    });

    it("maps a thrown exception to null (no crash propagation)", async () => {
      mockState.throwAuthError = true;
      const session = await safeGetSession();
      expect(session).toBeNull();
    });

    it("maps a createClient failure to null", async () => {
      mockState.createClientThrow = true;
      const session = await safeGetSession();
      expect(session).toBeNull();
    });

    it("returns null when there is no session (unauthenticated)", async () => {
      const session = await safeGetSession();
      expect(session).toBeNull();
    });
  });

  describe("safeGetUser", () => {
    it("returns the user on success", async () => {
      mockState.user = {
        id: "user-1",
        email: "test@example.com",
        app_metadata: {},
        user_metadata: {},
        aud: "authenticated",
        created_at: new Date().toISOString(),
      };
      const user = await safeGetUser();
      expect(user).toEqual(mockState.user as User | null);
    });

    it("maps an auth error to null (error mapping)", async () => {
      mockState.authError = { message: "Unauthorized" };
      const user = await safeGetUser();
      expect(user).toBeNull();
    });

    it("maps a thrown exception to null (no crash propagation)", async () => {
      mockState.throwAuthError = true;
      const user = await safeGetUser();
      expect(user).toBeNull();
    });

    it("returns null when there is no user (unauthenticated)", async () => {
      const user = await safeGetUser();
      expect(user).toBeNull();
    });
  });

  describe("safeGetUserWithProfile", () => {
    it("returns user plus profile on success", async () => {
      mockState.user = { id: "user-1", email: "test@example.com" };
      mockState.profile = {
        id: "user-1",
        first_name: "Test",
        second_name: null,
        avatar_url: null,
        email: "test@example.com",
      };
      const result = await safeGetUserWithProfile();
      expect(result).toEqual({
        id: "user-1",
        email: "test@example.com",
        profile: { id: "user-1", first_name: "Test", second_name: null, avatar_url: null, email: "test@example.com" },
      });
    });

    it("maps an auth error to null (error mapping)", async () => {
      mockState.authError = { message: "Unauthorized" };
      const result = await safeGetUserWithProfile();
      expect(result).toBeNull();
    });

    it("maps a missing user to null", async () => {
      const result = await safeGetUserWithProfile();
      expect(result).toBeNull();
    });

    it("degrades to profile: null when the profile fetch throws (no token leak)", async () => {
      mockState.user = { id: "user-1", email: "test@example.com" };
      mockState.profileThrow = true;
      const result = await safeGetUserWithProfile();
      expect(result).toEqual({ id: "user-1", email: "test@example.com", profile: null });
    });

    it("degrades to profile: null when the profile query returns an error", async () => {
      mockState.user = { id: "user-1", email: "test@example.com" };
      mockState.profileError = { message: "profiles RLS denied" };
      const result = await safeGetUserWithProfile();
      expect(result).toEqual({ id: "user-1", email: "test@example.com", profile: null });
    });

    it("maps a createClient failure to null", async () => {
      mockState.createClientThrow = true;
      const result = await safeGetUserWithProfile();
      expect(result).toBeNull();
    });
  });

  describe("safeCheckIsAdmin", () => {
    it("returns true when the admin check reports admin", async () => {
      mockState.isAdmin = true;
      expect(await safeCheckIsAdmin()).toBe(true);
    });

    it("returns false when the admin check reports non-admin", async () => {
      mockState.isAdmin = false;
      expect(await safeCheckIsAdmin()).toBe(false);
    });

    it("maps a thrown admin lookup to false (fail-closed, no crash propagation)", async () => {
      mockState.adminAuthThrow = true;
      expect(await safeCheckIsAdmin()).toBe(false);
    });
  });

  describe("isDatabaseAvailable", () => {
    it("returns true when the probe query succeeds", async () => {
      expect(await isDatabaseAvailable()).toBe(true);
    });

    it("maps a query error to false (error mapping)", async () => {
      mockState.dbError = { message: "DB down" };
      expect(await isDatabaseAvailable()).toBe(false);
    });

    it("maps a thrown exception to false (no crash propagation)", async () => {
      mockState.dbThrow = true;
      expect(await isDatabaseAvailable()).toBe(false);
    });

    it("maps a createClient failure to false", async () => {
      mockState.createClientThrow = true;
      expect(await isDatabaseAvailable()).toBe(false);
    });
  });
});
