/**
 * `dispatchMfaSms` destination-binding tests.
 *
 * The action must send only to the phone stored on the caller's own
 * profile record (fetched server-side). A caller-supplied `phone`
 * that differs from the stored one — or a missing/invalid stored
 * phone — must fail closed with no provider call, so an
 * authenticated user cannot redirect verification-code SMS to an
 * arbitrary number by rotating the client-supplied destination.
 *
 * Supabase and the SMS provider are mocked; fake 555 numbers only.
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";

import { dispatchMfaSms } from "@/app/actions/mfa";

const PROFILE_ID = "profile-123";
const STORED_PHONE = "+15551230101";
const VICTIM_PHONE = "+15551239999";

const mockState = {
  user: { id: PROFILE_ID } as { id: string } | null,
  authError: null as { message: string } | null,
  profile: { phone: STORED_PHONE } as { phone: string | null } | null,
  profileError: null as { message: string } | null,
  profileQueries: [] as Array<{
    table: string;
    columns: string;
    column: string;
    value: string;
  }>,
  sendCalls: [] as Array<{ to: string; code: string }>,
  sendError: null as Error | null,
};

mock.module("@/lib/logger", () => ({
  createLogger: mock(() => ({
    info: mock(() => {}),
    warn: mock(() => {}),
    error: mock(() => {}),
  })),
}));

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => ({
    auth: {
      getUser: mock(async () => ({
        data: { user: mockState.user },
        error: mockState.authError,
      })),
    },
    from: mock((table: string) => ({
      select: mock((columns: string) => ({
        eq: mock((column: string, value: string) => {
          mockState.profileQueries.push({ table, columns, column, value });
          return {
            single: mock(async () => ({
              data: mockState.profile,
              error: mockState.profileError,
            })),
          };
        }),
      })),
    })),
  })),
}));

mock.module("@/lib/security/sms-provider", () => {
  class MockSmsProviderError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = "SmsProviderError";
      this.code = code;
    }
  }
  return {
    SmsProviderError: MockSmsProviderError,
    sendMfaVerificationSms: mock(async (args: { to: string; code: string }) => {
      mockState.sendCalls.push(args);
      if (mockState.sendError) throw mockState.sendError;
      return { provider: "twilio", providerMessageSid: "SMtest123" };
    }),
  };
});

beforeEach(() => {
  mockState.user = { id: PROFILE_ID };
  mockState.authError = null;
  mockState.profile = { phone: STORED_PHONE };
  mockState.profileError = null;
  mockState.profileQueries = [];
  mockState.sendCalls = [];
  mockState.sendError = null;
});

describe("dispatchMfaSms destination binding", () => {
  it("sends to the stored profile phone when the supplied phone matches", async () => {
    const result = await dispatchMfaSms({
      profileId: PROFILE_ID,
      phone: STORED_PHONE,
      code: "123456",
    });

    expect(result).toEqual({ success: true });
    expect(mockState.sendCalls).toEqual([{ to: STORED_PHONE, code: "123456" }]);
    expect(mockState.profileQueries).toEqual([
      { table: "profiles", columns: "phone", column: "id", value: PROFILE_ID },
    ]);
  });

  it("rejects a supplied phone that differs from the stored phone, with no provider call", async () => {
    const result = await dispatchMfaSms({
      profileId: PROFILE_ID,
      phone: VICTIM_PHONE,
      code: "123456",
    });

    expect(result).toEqual({ success: false, error: "invalid_phone" });
    expect(mockState.sendCalls).toHaveLength(0);
  });

  it("rejects when no phone is stored on the profile, with no provider call", async () => {
    mockState.profile = { phone: null };

    const result = await dispatchMfaSms({
      profileId: PROFILE_ID,
      phone: STORED_PHONE,
      code: "123456",
    });

    expect(result).toEqual({ success: false, error: "invalid_phone" });
    expect(mockState.sendCalls).toHaveLength(0);
  });

  it("rejects when the stored phone is not E.164, with no provider call", async () => {
    mockState.profile = { phone: "5550101" };

    const result = await dispatchMfaSms({
      profileId: PROFILE_ID,
      phone: "5550101",
      code: "123456",
    });

    expect(result).toEqual({ success: false, error: "invalid_phone" });
    expect(mockState.sendCalls).toHaveLength(0);
  });

  it("rejects when the profile lookup errors, with no provider call", async () => {
    mockState.profile = null;
    mockState.profileError = { message: "db unavailable" };

    const result = await dispatchMfaSms({
      profileId: PROFILE_ID,
      phone: STORED_PHONE,
      code: "123456",
    });

    expect(result).toEqual({ success: false, error: "invalid_phone" });
    expect(mockState.sendCalls).toHaveLength(0);
  });

  it("rejects another user's profileId as unauthorized, with no provider call", async () => {
    const result = await dispatchMfaSms({
      profileId: "someone-else",
      phone: STORED_PHONE,
      code: "123456",
    });

    expect(result).toEqual({ success: false, error: "unauthorized" });
    expect(mockState.sendCalls).toHaveLength(0);
  });

  it("maps a provider rate-limit error to sms_rate_limited", async () => {
    const { SmsProviderError } = await import("@/lib/security/sms-provider");
    mockState.sendError = new SmsProviderError("rate_limited", "rate limited");

    const result = await dispatchMfaSms({
      profileId: PROFILE_ID,
      phone: STORED_PHONE,
      code: "123456",
    });

    expect(result).toEqual({ success: false, error: "sms_rate_limited" });
    expect(mockState.sendCalls).toHaveLength(1);
  });
});
