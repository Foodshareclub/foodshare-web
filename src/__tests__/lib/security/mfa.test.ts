/**
 * MFA Service Tests
 *
 * Replaces the former stub (which asserted only local array contents).
 * Covers the challenge/verify state machine branches: RPC and query error
 * paths, challenge creation + code delivery (email/SMS), enrollment,
 * disabling + session invalidation, backup-code verification (invalid /
 * used / valid), and the admin AAL2 gates.
 *
 * The Supabase client and logger are mocked via mock.module before the
 * module under test is imported.
 */

import { describe, expect, it, mock, beforeEach } from "bun:test";

// ---------------------------------------------------------------------------
// Mock state
// ---------------------------------------------------------------------------

interface QueryResult {
  data: unknown;
  error: Error | null;
}

interface CallRecord {
  kind: "from" | "rpc";
  table?: string;
  fn?: string;
  op?: string;
  payload?: unknown;
  args?: unknown[];
}

const state = {
  /** Per-table result: a single result, or a queue consumed in order. */
  tables: new Map<string, QueryResult | QueryResult[]>(),
  /** Per-rpc-function result. */
  rpcResults: new Map<string, QueryResult>(),
  /** RPC function names that should throw instead of resolving. */
  throwingRpc: new Set<string>(),
  /** Table names whose from() call throws synchronously (catch-branch trigger). */
  throwingTables: new Set<string>(),
  user: null as { id: string } | null,
  calls: [] as CallRecord[],
};

function nextTableResult(table: string): QueryResult {
  const entry = state.tables.get(table);
  if (entry === undefined) return { data: null, error: null };
  if (Array.isArray(entry)) {
    return entry.length > 0 ? (entry.shift() as QueryResult) : { data: null, error: null };
  }
  return entry;
}

/** Chainable query builder mimicking the supabase-js surface used by mfa.ts. */
function makeBuilder(table: string): Record<string, unknown> {
  const record: CallRecord = { kind: "from", table };
  const builder: Record<string, unknown> = {
    select: (...args: unknown[]) => {
      record.op = record.op ?? "select";
      record.args = args;
      return builder;
    },
    eq: () => builder,
    in: () => builder,
    gt: () => builder,
    order: () => builder,
    limit: () => builder,
    update: (payload: unknown) => {
      record.op = "update";
      record.payload = payload;
      return builder;
    },
    upsert: (payload: unknown) => {
      record.op = "upsert";
      record.payload = payload;
      state.calls.push(record);
      return Promise.resolve(nextTableResult(table));
    },
    insert: (payload: unknown) => {
      record.op = "insert";
      record.payload = payload;
      state.calls.push(record);
      return Promise.resolve(nextTableResult(table));
    },
    single: () => {
      state.calls.push(record);
      return Promise.resolve(nextTableResult(table));
    },
    maybeSingle: () => {
      state.calls.push(record);
      return Promise.resolve(nextTableResult(table));
    },
    // Directly-awaited builders (update().eq(), etc.) resolve through then.
    then: (onFulfilled: (value: QueryResult) => unknown, onRejected?: (reason: unknown) => unknown) => {
      state.calls.push(record);
      return Promise.resolve(nextTableResult(table)).then(onFulfilled, onRejected);
    },
  };
  return builder;
}

const logCalls: { level: string; args: unknown[] }[] = [];

mock.module("@/lib/logger", () => ({
  createLogger: () => ({
    info: (...args: unknown[]) => logCalls.push({ level: "info", args }),
    error: (...args: unknown[]) => logCalls.push({ level: "error", args }),
    warn: (...args: unknown[]) => logCalls.push({ level: "warn", args }),
    debug: (...args: unknown[]) => logCalls.push({ level: "debug", args }),
  }),
}));

mock.module("@/lib/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      if (state.throwingTables.has(table)) throw new Error(`${table} exploded`);
      return makeBuilder(table);
    },
    rpc: (fn: string, args: unknown) => {
      state.calls.push({ kind: "rpc", fn, args: [args] });
      if (state.throwingRpc.has(fn)) return Promise.reject(new Error(`${fn} exploded`));
      return Promise.resolve(state.rpcResults.get(fn) ?? { data: null, error: null });
    },
    auth: {
      getUser: async () => ({ data: { user: state.user }, error: null }),
    },
  },
}));

// Import AFTER the module stubs are registered.
const { MFAService, checkAdminMFARequired, validateAdminAAL2 } = await import("@/lib/security/mfa");

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function resetState(): void {
  state.tables.clear();
  state.rpcResults.clear();
  state.throwingRpc.clear();
  state.throwingTables.clear();
  state.user = null;
  state.calls.length = 0;
  logCalls.length = 0;
}

function opsFor(table: string): CallRecord[] {
  return state.calls.filter((c) => c.kind === "from" && c.table === table);
}

const PROFILE_ID = "profile-1";

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("MFAService", () => {
  beforeEach(() => {
    resetState();
  });

  // -------------------------------------------------------------------------
  // isMFAEnabled
  // -------------------------------------------------------------------------

  describe("isMFAEnabled", () => {
    it("returns false on query error", async () => {
      state.tables.set("mfa_configuration", { data: null, error: new Error("db down") });
      expect(await MFAService.isMFAEnabled(PROFILE_ID)).toBe(false);
    });

    it("returns false when no row exists", async () => {
      state.tables.set("mfa_configuration", { data: null, error: null });
      expect(await MFAService.isMFAEnabled(PROFILE_ID)).toBe(false);
    });

    it("returns the stored flag", async () => {
      state.tables.set("mfa_configuration", { data: { is_mfa_enabled: true }, error: null });
      expect(await MFAService.isMFAEnabled(PROFILE_ID)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // requiresMFA / getCurrentAAL
  // -------------------------------------------------------------------------

  describe("requiresMFA", () => {
    it("returns false on rpc error", async () => {
      state.rpcResults.set("requires_mfa", { data: null, error: new Error("rpc down") });
      expect(await MFAService.requiresMFA(PROFILE_ID)).toBe(false);
    });

    it("returns the rpc boolean", async () => {
      state.rpcResults.set("requires_mfa", { data: true, error: null });
      expect(await MFAService.requiresMFA(PROFILE_ID)).toBe(true);
    });
  });

  describe("getCurrentAAL", () => {
    it("falls back to aal1 on rpc error", async () => {
      state.rpcResults.set("get_current_aal", { data: null, error: new Error("rpc down") });
      expect(await MFAService.getCurrentAAL(PROFILE_ID)).toBe("aal1");
    });

    it("falls back to aal1 when rpc returns nothing", async () => {
      state.rpcResults.set("get_current_aal", { data: null, error: null });
      expect(await MFAService.getCurrentAAL(PROFILE_ID)).toBe("aal1");
    });

    it("returns aal2 when the rpc says so", async () => {
      state.rpcResults.set("get_current_aal", { data: "aal2", error: null });
      expect(await MFAService.getCurrentAAL(PROFILE_ID)).toBe("aal2");
    });
  });

  // -------------------------------------------------------------------------
  // getConfiguration
  // -------------------------------------------------------------------------

  describe("getConfiguration", () => {
    it("returns null on error", async () => {
      state.tables.set("mfa_configuration", { data: null, error: new Error("nope") });
      expect(await MFAService.getConfiguration(PROFILE_ID)).toBeNull();
    });

    it("returns the row", async () => {
      state.tables.set("mfa_configuration", { data: { id: "cfg-1", is_mfa_enabled: true }, error: null });
      const config = await MFAService.getConfiguration(PROFILE_ID);
      expect(config?.id).toBe("cfg-1");
    });
  });

  // -------------------------------------------------------------------------
  // createChallenge
  // -------------------------------------------------------------------------

  describe("createChallenge", () => {
    it("returns the rpc error message on failure", async () => {
      state.rpcResults.set("create_mfa_challenge", { data: null, error: new Error("rate limited") });
      const result = await MFAService.createChallenge(PROFILE_ID, "email");
      expect(result).toEqual({ success: false, error: "rate limited" });
    });

    it("returns the generic error when the rpc throws", async () => {
      state.throwingRpc.add("create_mfa_challenge");
      const result = await MFAService.createChallenge(PROFILE_ID, "email");
      expect(result).toEqual({ success: false, error: "Failed to create MFA challenge" });
    });

    it("does not send a code when the challenge carries none", async () => {
      state.rpcResults.set("create_mfa_challenge", {
        data: { success: false, locked_until: "2027-01-01T00:00:00Z" },
        error: null,
      });
      const result = await MFAService.createChallenge(PROFILE_ID, "email");
      expect(result.success).toBe(false);
      expect(opsFor("email_queue")).toHaveLength(0);
    });

    it("sends the code via email_queue for the email method", async () => {
      state.rpcResults.set("create_mfa_challenge", {
        data: { success: true, challenge_id: "ch-1", code: "123456", expires_at: "2027-01-01T00:05:00Z" },
        error: null,
      });
      state.tables.set("profiles", {
        data: { email: "user@example.com", phone: "+15551234567", first_name: "Ada" },
        error: null,
      });

      const result = await MFAService.createChallenge(PROFILE_ID, "email");

      expect(result.success).toBe(true);
      const inserts = opsFor("email_queue").filter((c) => c.op === "insert");
      expect(inserts).toHaveLength(1);
      const payload = inserts[0]?.payload as {
        recipient_email: string;
        email_type: string;
        template_data: { code: string };
      };
      expect(payload.recipient_email).toBe("user@example.com");
      expect(payload.email_type).toBe("mfa_verification");
      expect(payload.template_data.code).toBe("123456");
    });

    it("logs the code in dev mode for the sms method (no provider call)", async () => {
      state.rpcResults.set("create_mfa_challenge", {
        data: { success: true, challenge_id: "ch-2", code: "654321" },
        error: null,
      });
      state.tables.set("profiles", {
        data: { email: "user@example.com", phone: "+15551234567", first_name: "Ada" },
        error: null,
      });

      const result = await MFAService.createChallenge(PROFILE_ID, "sms");

      expect(result.success).toBe(true);
      const debug = logCalls.find((c) => c.level === "debug");
      expect(debug).toBeDefined();
      expect(JSON.stringify(debug?.args)).toContain("654321");
      expect(opsFor("email_queue")).toHaveLength(0);
    });

    it("surfaces a generic error when code delivery fails (profile missing)", async () => {
      state.rpcResults.set("create_mfa_challenge", {
        data: { success: true, challenge_id: "ch-3", code: "111111" },
        error: null,
      });
      state.tables.set("profiles", { data: null, error: new Error("not found") });

      const result = await MFAService.createChallenge(PROFILE_ID, "email");
      // sendVerificationCode throws -> createChallenge catch -> generic error.
      expect(result).toEqual({ success: false, error: "Failed to create MFA challenge" });
    });
  });

  // -------------------------------------------------------------------------
  // verifyChallenge
  // -------------------------------------------------------------------------

  describe("verifyChallenge", () => {
    it("returns the rpc error message on failure", async () => {
      state.rpcResults.set("verify_mfa_challenge", { data: null, error: new Error("expired") });
      const result = await MFAService.verifyChallenge("ch-1", "000000", PROFILE_ID);
      expect(result).toEqual({ success: false, error: "expired" });
    });

    it("returns the generic error when the rpc throws", async () => {
      state.throwingRpc.add("verify_mfa_challenge");
      const result = await MFAService.verifyChallenge("ch-1", "000000", PROFILE_ID);
      expect(result).toEqual({ success: false, error: "Failed to verify MFA code" });
    });

    it("passes through a successful verification and logs it", async () => {
      state.rpcResults.set("verify_mfa_challenge", {
        data: { success: true, session_id: "sess-1", aal: "aal2", verified_at: "2027-01-01T00:00:00Z" },
        error: null,
      });
      const result = await MFAService.verifyChallenge("ch-1", "123456", PROFILE_ID);
      expect(result.success).toBe(true);
      expect(result.aal).toBe("aal2");
      expect(logCalls.some((c) => c.level === "info")).toBe(true);
    });

    it("passes through a failed code with attempts remaining", async () => {
      state.rpcResults.set("verify_mfa_challenge", {
        data: { success: false, error: "Incorrect code", attempts_remaining: 4 },
        error: null,
      });
      const result = await MFAService.verifyChallenge("ch-1", "000000", PROFILE_ID);
      expect(result.success).toBe(false);
      expect(result.attempts_remaining).toBe(4);
    });
  });

  // -------------------------------------------------------------------------
  // enrollMFA
  // -------------------------------------------------------------------------

  describe("enrollMFA", () => {
    it("fails when backup code generation fails", async () => {
      state.rpcResults.set("generate_backup_codes", { data: null, error: new Error("gen failed") });
      const result = await MFAService.enrollMFA(PROFILE_ID, "email");
      expect(result).toEqual({ success: false, error: "gen failed" });
      expect(opsFor("mfa_configuration")).toHaveLength(0);
    });

    it("fails when the configuration upsert fails", async () => {
      state.rpcResults.set("generate_backup_codes", { data: ["c1", "c2"], error: null });
      state.tables.set("mfa_configuration", { data: null, error: new Error("write failed") });
      const result = await MFAService.enrollMFA(PROFILE_ID, "email");
      expect(result.success).toBe(false);
    });

    it("enrolls with email and returns the backup codes", async () => {
      state.rpcResults.set("generate_backup_codes", { data: ["c1", "c2"], error: null });
      state.tables.set("mfa_configuration", { data: null, error: null });

      const result = await MFAService.enrollMFA(PROFILE_ID, "email");

      expect(result.success).toBe(true);
      expect(result.backup_codes).toEqual(["c1", "c2"]);
      const upserts = opsFor("mfa_configuration").filter((c) => c.op === "upsert");
      expect(upserts).toHaveLength(1);
      const payload = upserts[0]?.payload as { is_mfa_enabled: boolean; mfa_method: string; backup_codes: string[] };
      expect(payload.is_mfa_enabled).toBe(true);
      expect(payload.mfa_method).toBe("email");
      expect(payload.backup_codes).toEqual(["c1", "c2"]);
      // No phone update for email enrollment.
      expect(opsFor("profiles")).toHaveLength(0);
    });

    it("updates the profile phone when enrolling with sms + number", async () => {
      state.rpcResults.set("generate_backup_codes", { data: ["c1"], error: null });
      state.tables.set("mfa_configuration", { data: null, error: null });

      const result = await MFAService.enrollMFA(PROFILE_ID, "sms", "+15550001111");

      expect(result.success).toBe(true);
      const profileUpdates = opsFor("profiles").filter((c) => c.op === "update");
      expect(profileUpdates).toHaveLength(1);
      expect(profileUpdates[0]?.payload).toEqual({ phone: "+15550001111" });
    });

    it("returns the generic error when an exception escapes", async () => {
      state.throwingRpc.add("generate_backup_codes");
      const result = await MFAService.enrollMFA(PROFILE_ID, "email");
      expect(result).toEqual({ success: false, error: "Failed to enroll in MFA" });
    });
  });

  // -------------------------------------------------------------------------
  // disableMFA
  // -------------------------------------------------------------------------

  describe("disableMFA", () => {
    it("fails when the configuration update fails and does not touch sessions", async () => {
      state.tables.set("mfa_configuration", { data: null, error: new Error("write failed") });
      const result = await MFAService.disableMFA(PROFILE_ID);
      expect(result.success).toBe(false);
      expect(opsFor("mfa_sessions")).toHaveLength(0);
    });

    it("disables and invalidates active sessions", async () => {
      state.tables.set("mfa_configuration", { data: null, error: null });
      state.tables.set("mfa_sessions", { data: null, error: null });

      const result = await MFAService.disableMFA(PROFILE_ID);

      expect(result).toEqual({ success: true });
      const cfgUpdates = opsFor("mfa_configuration").filter((c) => c.op === "update");
      expect(cfgUpdates).toHaveLength(1);
      expect((cfgUpdates[0]?.payload as { is_mfa_enabled: boolean }).is_mfa_enabled).toBe(false);
      const sessionUpdates = opsFor("mfa_sessions").filter((c) => c.op === "update");
      expect(sessionUpdates).toHaveLength(1);
      expect((sessionUpdates[0]?.payload as { is_active: boolean }).is_active).toBe(false);
    });

    it("returns the generic error when an exception escapes", async () => {
      state.throwingTables.add("mfa_configuration");
      const result = await MFAService.disableMFA(PROFILE_ID);
      expect(result).toEqual({ success: false, error: "Failed to disable MFA" });
    });
  });

  // -------------------------------------------------------------------------
  // getActiveSession / updateSessionActivity
  // -------------------------------------------------------------------------

  describe("getActiveSession", () => {
    it("returns null on error or missing row", async () => {
      state.tables.set("mfa_sessions", { data: null, error: new Error("none") });
      expect(await MFAService.getActiveSession(PROFILE_ID)).toBeNull();
    });

    it("returns the active session row", async () => {
      state.tables.set("mfa_sessions", {
        data: { id: "s-1", session_id: "sess-1", current_aal: "aal2", is_active: true },
        error: null,
      });
      const session = await MFAService.getActiveSession(PROFILE_ID);
      expect(session?.session_id).toBe("sess-1");
    });
  });

  describe("updateSessionActivity", () => {
    it("extends expiry by one hour", async () => {
      state.tables.set("mfa_sessions", { data: null, error: null });
      const before = Date.now();
      await MFAService.updateSessionActivity("sess-1");
      const updates = opsFor("mfa_sessions").filter((c) => c.op === "update");
      expect(updates).toHaveLength(1);
      const payload = updates[0]?.payload as { last_activity_at: string; expires_at: string };
      const expiryMs = new Date(payload.expires_at).getTime();
      expect(expiryMs).toBeGreaterThanOrEqual(before + 60 * 60 * 1000 - 5000);
      expect(expiryMs).toBeLessThanOrEqual(Date.now() + 60 * 60 * 1000 + 5000);
    });
  });

  // -------------------------------------------------------------------------
  // verifyBackupCode
  // -------------------------------------------------------------------------

  describe("verifyBackupCode", () => {
    it("fails when there is no configuration", async () => {
      state.tables.set("mfa_configuration", { data: null, error: new Error("missing") });
      const result = await MFAService.verifyBackupCode(PROFILE_ID, "c1");
      expect(result).toEqual({ success: false, error: "No backup codes available" });
    });

    it("fails when the configuration has no backup codes", async () => {
      state.tables.set("mfa_configuration", { data: { backup_codes: null }, error: null });
      const result = await MFAService.verifyBackupCode(PROFILE_ID, "c1");
      expect(result).toEqual({ success: false, error: "No backup codes available" });
    });

    it("fails on an unknown code", async () => {
      state.tables.set("mfa_configuration", {
        data: { backup_codes: ["c1", "c2"], backup_codes_used: [] },
        error: null,
      });
      const result = await MFAService.verifyBackupCode(PROFILE_ID, "nope");
      expect(result).toEqual({ success: false, error: "Invalid backup code" });
    });

    it("fails on an already-used code", async () => {
      state.tables.set("mfa_configuration", {
        data: { backup_codes: ["c1", "c2"], backup_codes_used: ["c1"] },
        error: null,
      });
      const result = await MFAService.verifyBackupCode(PROFILE_ID, "c1");
      expect(result).toEqual({ success: false, error: "Backup code already used" });
    });

    it("marks a valid code used and opens an aal2 session", async () => {
      state.tables.set("mfa_configuration", {
        data: { backup_codes: ["c1", "c2"], backup_codes_used: [] },
        error: null,
      });
      state.tables.set("mfa_sessions", { data: null, error: null });

      const result = await MFAService.verifyBackupCode(PROFILE_ID, "c2");

      expect(result.success).toBe(true);
      expect(result.aal).toBe("aal2");
      expect(result.session_id).toBeTruthy();

      const cfgUpdates = opsFor("mfa_configuration").filter((c) => c.op === "update");
      expect(cfgUpdates).toHaveLength(1);
      const usedPayload = cfgUpdates[0]?.payload as { backup_codes_used: string[] };
      expect(usedPayload.backup_codes_used).toContain("c2");

      const sessionInserts = opsFor("mfa_sessions").filter((c) => c.op === "insert");
      expect(sessionInserts).toHaveLength(1);
      const sessionPayload = sessionInserts[0]?.payload as { current_aal: string; profile_id: string };
      expect(sessionPayload.current_aal).toBe("aal2");
      expect(sessionPayload.profile_id).toBe(PROFILE_ID);
    });

    it("returns the generic error when an exception escapes", async () => {
      state.tables.set("mfa_configuration", {
        data: { backup_codes: ["c1"], backup_codes_used: [] },
        error: null,
      });
      // randomUUID lives on Crypto.prototype; shadow it on the instance so
      // the call inside verifyBackupCode's try block throws a TypeError.
      const original = Object.getOwnPropertyDescriptor(crypto, "randomUUID");
      Object.defineProperty(crypto, "randomUUID", { value: undefined, configurable: true });
      try {
        const result = await MFAService.verifyBackupCode(PROFILE_ID, "c1");
        expect(result).toEqual({ success: false, error: "Failed to verify backup code" });
      } finally {
        if (original) Object.defineProperty(crypto, "randomUUID", original);
        else delete (crypto as unknown as Record<string, unknown>).randomUUID;
      }
    });
  });

  // -------------------------------------------------------------------------
  // checkAdminMFARequired
  // -------------------------------------------------------------------------

  describe("checkAdminMFARequired", () => {
    it("is not required without a user", async () => {
      state.user = null;
      expect(await checkAdminMFARequired()).toEqual({ required: false, currentAAL: "aal1", isAdmin: false });
    });

    it("is not required for a non-admin", async () => {
      state.user = { id: "user-1" };
      state.tables.set("user_roles", { data: null, error: null });
      expect(await checkAdminMFARequired()).toEqual({ required: false, currentAAL: "aal1", isAdmin: false });
    });

    it("requires MFA for an admin at aal1", async () => {
      state.user = { id: "user-1" };
      state.tables.set("user_roles", { data: { roles: { name: "admin" } }, error: null });
      state.rpcResults.set("get_current_aal", { data: "aal1", error: null });
      expect(await checkAdminMFARequired()).toEqual({ required: true, currentAAL: "aal1", isAdmin: true });
    });

    it("does not require MFA for an admin already at aal2", async () => {
      state.user = { id: "user-1" };
      state.tables.set("user_roles", { data: { roles: { name: "superadmin" } }, error: null });
      state.rpcResults.set("get_current_aal", { data: "aal2", error: null });
      expect(await checkAdminMFARequired()).toEqual({ required: false, currentAAL: "aal2", isAdmin: true });
    });
  });

  // -------------------------------------------------------------------------
  // validateAdminAAL2
  // -------------------------------------------------------------------------

  describe("validateAdminAAL2", () => {
    it("is invalid without a user", async () => {
      state.user = null;
      expect(await validateAdminAAL2()).toEqual({ valid: false, error: "Not authenticated" });
    });

    it("is invalid at aal1", async () => {
      state.user = { id: "user-1" };
      state.rpcResults.set("get_current_aal", { data: "aal1", error: null });
      const result = await validateAdminAAL2();
      expect(result.valid).toBe(false);
      expect(result.error).toContain("Multi-factor authentication required");
    });

    it("is valid at aal2", async () => {
      state.user = { id: "user-1" };
      state.rpcResults.set("get_current_aal", { data: "aal2", error: null });
      expect(await validateAdminAAL2()).toEqual({ valid: true });
    });
  });
});
