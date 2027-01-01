/**
 * Contract tests for the invitation action envelope + auth/authz boundary
 * (src/app/actions/invitation.ts, sendInvitations).
 *
 * Ported from PR #456 (card t_9a679c01) and updated by t_7bc746a1, which
 * implements the F1-F4 fixes in src/app/actions/invitation.ts that this
 * file now pins. Sequencing:
 * PR #303 (referral-loop instrumentation) was CLOSED unmerged on
 * 2026-12-28 as superseded by the landed referral architecture
 * (#320/#321/#322 + #401, which salvaged the invite-link mint onto
 * mint_referral_code()). This file pins the POST-supersession envelope on
 * origin/main (f5de6a9b), not the #303 branch model (deterministic
 * sha256 codes / fs_ref cookie / user_events-only). The referral-link
 * behaviour itself is already covered by invitation.test.ts (#401);
 * this file pins what that file does not: the exact envelope, the
 * auth boundary, validation, and the error paths.
 *
 * Contract pinned here:
 *
 *  - envelope: the SECONDARY ServerActionResult system from @/lib/errors.
 *    Success is exactly successVoid(): { success: true, data: undefined }
 *    (NOT serverActionSuccess, NOT ActionResult). Failure is exactly
 *    { success: false, error: { message, code } } — exactly two error keys,
 *    no `details` ever. Exact key sets are pinned with toStrictEqual so
 *    the shape cannot drift silently.
 *
 *  - auth boundary (401-equivalent): a Next server action returns no HTTP
 *    status, so the boundary is the envelope code. supabase.auth.getUser()
 *    runs first; a missing user OR a getUser error (even with a user
 *    present) rejects with code UNAUTHORIZED and the fixed message
 *    "You must be logged in to send invitations" — the raw session error
 *    is discarded. Rejection happens before validation, the referral
 *    mint, email-service creation, any send, and trackEvent. There is no
 *    role/admin check: any authenticated session may send, and the
 *    inviter identity (fromName, user.email) always comes from the
 *    session, never from input. A per-user rate limit (20 calls per
 *    60s, keyed by user.id) is checked after the recipient cap and
 *    before mint/service creation; exhaustion rejects with RATE_LIMIT
 *    and zero sends.
 *
 *  - validation: no zod — an inline regex filter keeps only
 *    /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/ addresses. Zero survivors rejects with
 *    VALIDATION_ERROR / "No valid emails provided" before the email
 *    service is created and before the mint. Auth precedes validation:
 *    unauthenticated + empty input is UNAUTHORIZED, not VALIDATION_ERROR.
 *
 *  - recipient bounds: exact-duplicate addresses are deduped
 *    (first occurrence wins) and the deduped list is capped at 20;
 *    over-cap rejects with VALIDATION_ERROR / "Too many emails
 *    provided" before mint, service creation, sends, or tracking.
 *
 *  - side effects on success: one sendEmail per deduped address
 *    (subject "<first_name|fallback> invited you to join FoodShare",
 *    options.to = { email }, options.from = contact@foodshare.club /
 *    FoodShare, emailType "announcement"), then exactly one
 *    trackEvent("Invitation Sent", { count, recipients }) with the
 *    DELIVERED list only. Sends ride Promise.allSettled: an individual
 *    sendEmail rejection or a fulfilled { success: false } marks that
 *    recipient undelivered but does not fail the envelope while at
 *    least one recipient was delivered; zero delivered rejects with
 *    UNKNOWN_ERROR and no trackEvent. The HTML body escapes
 *    fromName/user.email/inviteUrl; the plain-text subject keeps the
 *    raw name with CR/LF stripped.
 *
 *  - referral mint is best-effort: mint error, throw, empty/non-string
 *    data all degrade to the plain app URL and never fail the send;
 *    a code is carried URL-encoded (?ref=<encodeURIComponent(code)>).
 *
 *  - error paths: any throw inside the try (createClient, email-service
 *    creation, non-array input) surfaces as
 *    { success: false, error: { message: "Failed to send invitations",
 *    code: "UNKNOWN_ERROR" } } — the thrown error's message never leaks
 *    into the envelope. trackEvent is best-effort: a throw after sends
 *    no longer fails the envelope.
 *
 * Auth-guard mutation check (card acceptance): deleting the
 * `userError || !user` guard reddens every UNAUTHORIZED test; deleting
 * the zero-valid filter reddens the VALIDATION_ERROR tests.
 */
import { afterAll, beforeEach, describe, expect, it, mock } from "bun:test";

interface SentMail {
  content: { subject: string; html: string };
  options: { to: { email: string }; from: { email: string; name: string } };
  emailType: string;
}

const state = {
  createClientCalls: 0,
  createClientThrows: null as Error | null,
  user: null as {
    id: string;
    email?: string;
    user_metadata?: Record<string, unknown>;
  } | null,
  authError: null as { message: string } | null,
  rpcCalls: [] as string[],
  rpcData: "ABC123DEF456" as unknown,
  rpcError: null as { message: string } | null,
  rpcThrows: false,
  emailServiceCreateCalls: 0,
  emailServiceCreateThrows: null as Error | null,
  sent: [] as SentMail[],
  sendRejectFor: null as string | null,
  sendFailFor: null as string | null,
  trackCalls: [] as Array<{ name: string; props: unknown }>,
  trackThrows: false,
};

function resetState() {
  state.createClientCalls = 0;
  state.createClientThrows = null;
  state.user = {
    id: "inviter-1",
    email: "inviter@example.com",
    user_metadata: { first_name: "Ada" },
  };
  state.authError = null;
  state.rpcCalls = [];
  state.rpcData = "ABC123DEF456";
  state.rpcError = null;
  state.rpcThrows = false;
  state.emailServiceCreateCalls = 0;
  state.emailServiceCreateThrows = null;
  state.sent = [];
  state.sendRejectFor = null;
  state.sendFailFor = null;
  state.trackCalls = [];
  state.trackThrows = false;
}

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    state.createClientCalls += 1;
    if (state.createClientThrows) throw state.createClientThrows;
    return {
      auth: {
        getUser: mock(async () => ({
          data: { user: state.user },
          error: state.authError,
        })),
      },
      rpc: mock(async (fn: string) => {
        state.rpcCalls.push(fn);
        if (state.rpcThrows) throw new Error("rpc exploded");
        return { data: state.rpcData, error: state.rpcError };
      }),
    };
  }),
}));

mock.module("@/lib/email/unified-service", () => ({
  createUnifiedEmailService: mock(async () => {
    state.emailServiceCreateCalls += 1;
    if (state.emailServiceCreateThrows) throw state.emailServiceCreateThrows;
    return {
      sendEmail: mock(async (payload: SentMail) => {
        if (state.sendRejectFor === payload.options.to.email) {
          throw new Error("smtp down for this recipient");
        }
        if (state.sendFailFor === payload.options.to.email) {
          return { success: false };
        }
        state.sent.push(payload);
        return { success: true };
      }),
    };
  }),
}));

mock.module("@/app/actions/analytics", () => ({
  trackEvent: mock(async (name: string, props: unknown) => {
    state.trackCalls.push({ name, props });
    if (state.trackThrows) throw new Error("analytics sink down");
  }),
}));

const { sendInvitations } = await import("@/app/actions/invitation");

// The catch branch console.errors every failure; silence for the suite
// and restore afterwards so sibling files keep the real logger.
const realConsoleError = console.error;
console.error = (() => {}) as typeof console.error;

afterAll(() => {
  console.error = realConsoleError;
});

beforeEach(resetState);

function expectFailure(result: unknown, code: string, message: string) {
  expect(result).toStrictEqual({ success: false, error: { message, code } });
}

function expectSuccess(result: unknown) {
  expect(result).toStrictEqual({ success: true, data: undefined });
}

// ============================================================================
// Auth boundary — UNAUTHORIZED, before any other side effect
// ============================================================================

describe("invitation — auth boundary (UNAUTHORIZED)", () => {
  it("rejects a missing user with the exact UNAUTHORIZED envelope and no side effects", async () => {
    state.user = null;

    const result = await sendInvitations(["a@example.com"]);

    expectFailure(result, "UNAUTHORIZED", "You must be logged in to send invitations");
    expect(state.createClientCalls).toBe(1);
    expect(state.rpcCalls).toEqual([]);
    expect(state.emailServiceCreateCalls).toBe(0);
    expect(state.sent).toEqual([]);
    expect(state.trackCalls).toEqual([]);
  });

  it("rejects a getUser error even when a user object is present, discarding the raw error", async () => {
    state.authError = { message: "JWT expired: sensitive session detail" };

    const result = await sendInvitations(["a@example.com"]);

    expectFailure(result, "UNAUTHORIZED", "You must be logged in to send invitations");
    expect(state.rpcCalls).toEqual([]);
    expect(state.sent).toEqual([]);
    expect(state.trackCalls).toEqual([]);
  });

  it("checks auth before validation: unauthenticated + empty input is UNAUTHORIZED", async () => {
    state.user = null;

    const result = await sendInvitations([]);

    expectFailure(result, "UNAUTHORIZED", "You must be logged in to send invitations");
    expect(state.emailServiceCreateCalls).toBe(0);
  });
});

// ============================================================================
// Validation — inline regex filter, after auth, before mint/send
// ============================================================================

describe("invitation — validation (VALIDATION_ERROR)", () => {
  it("rejects an empty array without creating the email service or minting", async () => {
    const result = await sendInvitations([]);

    expectFailure(result, "VALIDATION_ERROR", "No valid emails provided");
    expect(state.emailServiceCreateCalls).toBe(0);
    expect(state.rpcCalls).toEqual([]);
    expect(state.sent).toEqual([]);
    expect(state.trackCalls).toEqual([]);
  });

  it("rejects when every address fails the regex (no TLD, missing local part, whitespace)", async () => {
    const result = await sendInvitations(["not-an-email", "a@b", "@x.com", "a b@c.com", ""]);

    expectFailure(result, "VALIDATION_ERROR", "No valid emails provided");
    expect(state.emailServiceCreateCalls).toBe(0);
    expect(state.sent).toEqual([]);
  });

  it("keeps only regex survivors and sends/tracks the filtered list", async () => {
    const result = await sendInvitations(["bad", "a@b.c", "also-bad@x", "b@example.com"]);

    expectSuccess(result);
    expect(state.sent.map((mail) => mail.options.to.email)).toEqual(["a@b.c", "b@example.com"]);
    expect(state.trackCalls).toEqual([
      {
        name: "Invitation Sent",
        props: { count: 2, recipients: ["a@b.c", "b@example.com"] },
      },
    ]);
  });
});

// ============================================================================
// Success envelope + payload shape
// ============================================================================

describe("invitation — success envelope and email payload", () => {
  it("resolves the exact successVoid envelope and one well-formed email per address", async () => {
    const result = await sendInvitations(["a@example.com"]);

    expectSuccess(result);
    expect(state.sent).toHaveLength(1);
    const mail = state.sent[0];
    expect(mail.content.subject).toBe("Ada invited you to join FoodShare");
    expect(mail.options).toEqual({
      to: { email: "a@example.com" },
      from: { email: "contact@foodshare.club", name: "FoodShare" },
    });
    expect(mail.emailType).toBe("announcement");
    // Inviter identity comes from the session, not from input.
    expect(mail.content.html).toContain("inviter@example.com");
    expect(mail.content.html).toContain('href="https://foodshare.club/?ref=ABC123DEF456"');
    expect(state.rpcCalls).toEqual(["mint_referral_code"]);
    expect(state.trackCalls).toEqual([
      {
        name: "Invitation Sent",
        props: { count: 1, recipients: ["a@example.com"] },
      },
    ]);
  });

  it("falls back to 'A FoodShare User' when the session has no first_name", async () => {
    state.user = {
      id: "inviter-2",
      email: "noname@example.com",
      user_metadata: {},
    };

    const result = await sendInvitations(["a@example.com"]);

    expectSuccess(result);
    expect(state.sent[0].content.subject).toBe("A FoodShare User invited you to join FoodShare");
    expect(state.sent[0].content.html).toContain("noname@example.com");
  });

  it("URL-encodes the referral code on the invite link", async () => {
    state.rpcData = "a b&c=d";

    const result = await sendInvitations(["a@example.com"]);

    expectSuccess(result);
    expect(state.sent[0].content.html).toContain('href="https://foodshare.club/?ref=a%20b%26c%3Dd"');
  });

  it("degrades to the plain link when the mint throws or returns a non-string", async () => {
    state.rpcThrows = true;
    expectSuccess(await sendInvitations(["a@example.com"]));
    expect(state.sent[0].content.html).toContain('href="https://foodshare.club"');
    expect(state.sent[0].content.html).not.toContain("?ref=");

    resetState();
    state.rpcData = 12345;
    expectSuccess(await sendInvitations(["a@example.com"]));
    expect(state.sent[0].content.html).not.toContain("?ref=");
  });

  it("tolerates an individual sendEmail rejection (Promise.allSettled) and tracks delivered only", async () => {
    state.sendRejectFor = "b@example.com";

    const result = await sendInvitations(["a@example.com", "b@example.com"]);

    expectSuccess(result);
    expect(state.sent.map((mail) => mail.options.to.email)).toEqual(["a@example.com"]);
    expect(state.trackCalls).toEqual([
      {
        name: "Invitation Sent",
        props: { count: 1, recipients: ["a@example.com"] },
      },
    ]);
  });
});

// ============================================================================
// Error paths — generic UNKNOWN_ERROR, no detail leak
// ============================================================================

describe("invitation — error paths (UNKNOWN_ERROR)", () => {
  it("maps a createClient throw to the generic envelope without leaking its message", async () => {
    state.createClientThrows = new Error("supabase unreachable: secret-internal-detail");

    const result = await sendInvitations(["a@example.com"]);

    expectFailure(result, "UNKNOWN_ERROR", "Failed to send invitations");
    expect(JSON.stringify(result)).not.toContain("secret-internal-detail");
  });

  it("maps an email-service creation throw to the generic envelope", async () => {
    state.emailServiceCreateThrows = new Error("provider misconfigured: secret-internal-detail");

    const result = await sendInvitations(["a@example.com"]);

    expectFailure(result, "UNKNOWN_ERROR", "Failed to send invitations");
    expect(JSON.stringify(result)).not.toContain("secret-internal-detail");
    expect(state.sent).toEqual([]);
  });

  it("maps non-array input to UNKNOWN_ERROR instead of throwing", async () => {
    const result = await sendInvitations("a@example.com" as never);

    expectFailure(result, "UNKNOWN_ERROR", "Failed to send invitations");
    expect(state.sent).toEqual([]);
  });

  it("succeeds when trackEvent throws, since analytics is best-effort", async () => {
    state.trackThrows = true;

    const result = await sendInvitations(["a@example.com"]);

    expectSuccess(result);
    expect(state.sent).toHaveLength(1);
  });
});

// ============================================================================
// Recipient bounds + per-user rate limit (F1), HTML escaping (F2),
// delivered-only accounting (F3)
// ============================================================================

describe("invitation — recipient cap and dedupe (F1)", () => {
  it("rejects 21 distinct valid addresses with VALIDATION_ERROR and no side effects", async () => {
    const emails = Array.from({ length: 21 }, (_, i) => `user${i}@example.com`);

    const result = await sendInvitations(emails);

    expectFailure(result, "VALIDATION_ERROR", "Too many emails provided");
    expect(state.sent).toEqual([]);
    expect(state.rpcCalls).toEqual([]);
    expect(state.emailServiceCreateCalls).toBe(0);
    expect(state.trackCalls).toEqual([]);
  });

  it("dedupes exact-duplicate addresses and sends/tracks once per unique address", async () => {
    const result = await sendInvitations(["a@example.com", "a@example.com", "b@example.com", "a@example.com"]);

    expectSuccess(result);
    expect(state.sent.map((mail) => mail.options.to.email)).toEqual(["a@example.com", "b@example.com"]);
    expect(state.trackCalls).toEqual([
      {
        name: "Invitation Sent",
        props: { count: 2, recipients: ["a@example.com", "b@example.com"] },
      },
    ]);
  });

  it("caps on the deduped list: 21 inputs collapsing to one unique address still succeeds", async () => {
    const result = await sendInvitations(Array(21).fill("same@example.com"));

    expectSuccess(result);
    expect(state.sent).toHaveLength(1);
    expect(state.trackCalls).toEqual([
      {
        name: "Invitation Sent",
        props: { count: 1, recipients: ["same@example.com"] },
      },
    ]);
  });

  it("rate-limits a user after 20 calls per minute with RATE_LIMIT and no new side effects", async () => {
    state.user = {
      id: "rate-limit-user",
      email: "limited@example.com",
      user_metadata: { first_name: "Lena" },
    };

    for (let i = 0; i < 20; i += 1) {
      expectSuccess(await sendInvitations(["a@example.com"]));
    }
    const sentBefore = state.sent.length;
    const rpcBefore = state.rpcCalls.length;
    const trackBefore = state.trackCalls.length;

    const result = await sendInvitations(["a@example.com"]);

    expectFailure(result, "RATE_LIMIT", "Too many invitation attempts. Please wait a moment and try again.");
    expect(state.sent).toHaveLength(sentBefore);
    expect(state.rpcCalls).toHaveLength(rpcBefore);
    expect(state.trackCalls).toHaveLength(trackBefore);
  });
});

describe("invitation — HTML escaping (F2)", () => {
  it("escapes HTML markup in first_name inside the email body", async () => {
    state.user = {
      id: "inviter-3",
      email: "inviter@example.com",
      user_metadata: { first_name: "</p><script>alert(1)</script>" },
    };

    const result = await sendInvitations(["a@example.com"]);

    expectSuccess(result);
    expect(state.sent[0].content.html).toContain("&lt;/p&gt;");
    expect(state.sent[0].content.html).toContain("&lt;script&gt;");
    expect(state.sent[0].content.html).not.toContain("<script>");
  });
});

describe("invitation — delivered-only accounting (F3)", () => {
  it("treats a fulfilled { success: false } as undelivered and tracks the survivor only", async () => {
    state.sendFailFor = "b@example.com";

    const result = await sendInvitations(["a@example.com", "b@example.com"]);

    expectSuccess(result);
    expect(state.sent.map((mail) => mail.options.to.email)).toEqual(["a@example.com"]);
    expect(state.trackCalls).toEqual([
      {
        name: "Invitation Sent",
        props: { count: 1, recipients: ["a@example.com"] },
      },
    ]);
  });

  it("fails with UNKNOWN_ERROR and no tracking when every recipient fails", async () => {
    state.sendRejectFor = "a@example.com";
    state.sendFailFor = "b@example.com";

    const result = await sendInvitations(["a@example.com", "b@example.com"]);

    expectFailure(result, "UNKNOWN_ERROR", "Failed to send invitations");
    expect(state.sent).toEqual([]);
    expect(state.trackCalls).toEqual([]);
  });
});
