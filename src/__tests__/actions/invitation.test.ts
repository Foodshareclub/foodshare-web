/**
 * Invitation Server Action — invite-email referral link (card t_b4ba9978,
 * salvaged onto the landed t_40ec8d13 referral design).
 *
 * sendInvitations mints the inviter's referral code via mint_referral_code()
 * and carries it on the invite link as ?ref=<code> so the landed
 * ReferralCapture + attribute_referral RPC can attribute the invitee. A
 * failed/empty mint falls back to the plain link and never blocks the send;
 * unauthenticated callers are rejected before minting or sending.
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";

interface SentMail {
  to?: { email?: string };
  content?: { html?: string };
}

const mockState = {
  user: null as { id: string; email?: string; user_metadata?: Record<string, unknown> } | null,
  authError: null as { message: string } | null,
  rpcData: null as unknown,
  rpcError: null as { message: string } | null,
  rpcCalls: [] as string[],
  sent: [] as SentMail[],
};

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => ({
    auth: {
      getUser: mock(async () => ({
        data: { user: mockState.user },
        error: mockState.authError,
      })),
    },
    rpc: mock(async (fn: string) => {
      mockState.rpcCalls.push(fn);
      return { data: mockState.rpcData, error: mockState.rpcError };
    }),
  })),
}));

mock.module("@/lib/email/unified-service", () => ({
  createUnifiedEmailService: mock(async () => ({
    sendEmail: mock(async (payload: SentMail) => {
      mockState.sent.push(payload);
      return { success: true };
    }),
  })),
}));

mock.module("@/app/actions/analytics", () => ({
  trackEvent: mock(async () => {}),
}));

import { sendInvitations } from "@/app/actions/invitation";

describe("sendInvitations invite referral link", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = "https://foodshare.club";
    mockState.user = {
      id: "inviter-1",
      email: "inviter@example.com",
      user_metadata: { first_name: "Ada" },
    };
    mockState.authError = null;
    mockState.rpcData = "ABC123DEF456";
    mockState.rpcError = null;
    mockState.rpcCalls = [];
    mockState.sent = [];
  });

  it("mints the inviter code and puts ?ref=<code> on every invite link", async () => {
    const res = await sendInvitations(["a@example.com", "b@example.com"]);

    expect(res.success).toBe(true);
    expect(mockState.rpcCalls).toEqual(["mint_referral_code"]);
    expect(mockState.sent).toHaveLength(2);
    for (const mail of mockState.sent) {
      expect(mail.content?.html).toContain('href="https://foodshare.club/?ref=ABC123DEF456"');
    }
  });

  it("falls back to the plain link when the mint errors", async () => {
    mockState.rpcData = null;
    mockState.rpcError = { message: "rpc down" };

    const res = await sendInvitations(["a@example.com"]);

    expect(res.success).toBe(true);
    expect(mockState.sent).toHaveLength(1);
    expect(mockState.sent[0].content?.html).toContain('href="https://foodshare.club"');
    expect(mockState.sent[0].content?.html).not.toContain("?ref=");
    expect(mockState.sent[0].content?.html).not.toContain("&ref=");
  });

  it("falls back to the plain link when the mint returns no code", async () => {
    mockState.rpcData = null;

    const res = await sendInvitations(["a@example.com"]);

    expect(res.success).toBe(true);
    expect(mockState.sent[0].content?.html).toContain('href="https://foodshare.club"');
    expect(mockState.sent[0].content?.html).not.toContain("?ref=");
    expect(mockState.sent[0].content?.html).not.toContain("&ref=");
  });

  it("rejects unauthenticated callers before minting or sending", async () => {
    mockState.user = null;

    const res = await sendInvitations(["a@example.com"]);

    expect(res.success).toBe(false);
    expect(mockState.rpcCalls).toEqual([]);
    expect(mockState.sent).toHaveLength(0);
  });
});
