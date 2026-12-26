/**
 * Contract tests for the database-email action envelope (src/app/actions/database-email.ts).
 *
 * The coverage-gap analysis (25/36 actions test-referenced) flagged this module.
 * Its actual contract, pinned here:
 *
 *  - schema: every action validates with zod `.parse()` — malformed input THROWS
 *    a ZodError (the error envelope the caller sees); the send layer is never
 *    touched on a validation failure.
 *  - envelope: valid input forwards exactly {to, slug, variables[, emailType,
 *    subject, replyTo]} to sendDatabaseTemplateEmail (or delegates preview/cache
 *    calls), and the downstream result passes through unwrapped — success or
 *    failure — so callers see the send layer's own envelope.
 *  - auth: there is NO session surface in this module — no rejection path exists
 *    to test. These are internal delegation actions, schema-gated only. The
 *    supabase spy below fails if a session dependency is ever added without a
 *    deliberate contract change.
 *  - error paths: ZodError issues name the offending field; downstream failure
 *    results ({ success: false, ... }) are returned as-is, never swallowed.
 *
 * zod v4 note: a `.optional().default(x)` field is REQUIRED in the action's
 * declared input type (`z.infer` yields the output type), but `.parse()` applies
 * the default when the field is absent at runtime. Tests that exercise the
 * runtime default — or feed malformed input — therefore bypass the declared type
 * with `as never`, matching the runtime path a plain-JS caller hits.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";
import { ZodError } from "zod";

interface SendCall {
  to: unknown;
  slug: string;
  variables: Record<string, unknown>;
  emailType?: string;
  subject?: string;
  replyTo?: string;
}

// Mirrors the send layer's DatabaseTemplateResult (not exported): the action
// returns whatever sendDatabaseTemplateEmail resolves with, unwrapped.
interface SendResult {
  success: boolean;
  messageId?: string;
  error?: string;
  source: "database" | "fallback";
  templateVersion?: number;
}

// Mirrors RenderedTemplate from @/lib/email/database-templates.
interface PreviewResult {
  subject: string;
  html: string;
  text: string;
  templateVersion: number;
  source: "database" | "fallback";
}

const state = {
  sendCalls: [] as SendCall[],
  sendResult: { success: true, messageId: "msg-1", source: "database" } as SendResult,
  previewArgs: null as { slug: string; variables: Record<string, unknown> } | null,
  previewResult: null as PreviewResult | null,
  supabaseTouched: false,
  clearEntryCalls: [] as string[],
  clearAllCalls: 0,
};

const sendDatabaseTemplateEmailMock = mock(async (opts: SendCall) => {
  state.sendCalls.push({ ...opts });
  return state.sendResult;
});

const previewDatabaseTemplateMock = mock(async (slug: string, variables: Record<string, unknown>) => {
  state.previewArgs = { slug, variables };
  return state.previewResult;
});

mock.module("@/lib/email/send", () => ({
  sendDatabaseTemplateEmail: sendDatabaseTemplateEmailMock,
  previewDatabaseTemplate: previewDatabaseTemplateMock,
}));

mock.module("@/lib/email/database-templates", () => ({
  clearTemplateCacheEntry: mock((slug: string) => {
    state.clearEntryCalls.push(slug);
  }),
  clearTemplateCache: mock(() => {
    state.clearAllCalls += 1;
  }),
}));

// Auth-surface pin: the module must never consult a session. If a supabase
// dependency is ever added, this spy fires and the auth tests below fail.
mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => {
    state.supabaseTouched = true;
    throw new Error("database-email actions must not touch a session");
  }),
}));

const {
  sendWelcomeEmail,
  sendEmailVerification,
  sendPasswordResetEmail,
  sendChatNotificationEmail,
  sendNewListingEmail,
  sendVolunteerWelcomeEmail,
  sendCompleteProfileEmail,
  sendFirstShareTipsEmail,
  sendMilestoneEmail,
  sendReengagementEmail,
  sendFeedbackAlertEmail,
  sendGenericTemplateEmail,
  previewTemplateEmail,
  invalidateTemplateCache,
} = await import("@/app/actions/database-email");

const validWelcome = { to: "user@example.com", name: "Tarlan" };

beforeEach(() => {
  state.sendCalls = [];
  state.sendResult = { success: true, messageId: "msg-1", source: "database" };
  state.previewArgs = null;
  state.previewResult = null;
  state.supabaseTouched = false;
  state.clearEntryCalls = [];
  state.clearAllCalls = 0;
  sendDatabaseTemplateEmailMock.mockClear();
  previewDatabaseTemplateMock.mockClear();
});

async function expectZodError(promise: Promise<unknown>, field: string): Promise<ZodError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ZodError);
  const zodError = caught as ZodError;
  expect(zodError.issues.length).toBeGreaterThan(0);
  expect(zodError.issues.some((issue) => issue.path.includes(field))).toBe(true);
  return zodError;
}

describe("database-email — schema (malformed input throws ZodError, send layer untouched)", () => {
  it("rejects a malformed recipient email", async () => {
    await expectZodError(sendWelcomeEmail({ to: "not-an-email", name: "Tarlan" } as never), "to");
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
  });

  it("rejects an empty name", async () => {
    await expectZodError(sendWelcomeEmail({ to: "user@example.com", name: "" }), "name");
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed verifyUrl", async () => {
    await expectZodError(sendEmailVerification({ to: "user@example.com", verifyUrl: "not-a-url" }), "verifyUrl");
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
  });

  it("rejects an oversized chat messagePreview (max 200)", async () => {
    await expectZodError(
      sendChatNotificationEmail({
        to: "user@example.com",
        recipientName: "R",
        senderName: "S",
        messagePreview: "x".repeat(201),
        chatUrl: "https://foodshare.club/chat",
      }),
      "messagePreview",
    );
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
  });

  it("rejects a completionPercent outside 0..100", async () => {
    await expectZodError(
      sendCompleteProfileEmail({ to: "user@example.com", name: "Tarlan", completionPercent: 101 }),
      "completionPercent",
    );
    await expectZodError(
      sendCompleteProfileEmail({ to: "user@example.com", name: "Tarlan", completionPercent: -1 }),
      "completionPercent",
    );
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
  });

  it("rejects daysSinceLastVisit below the schema minimum of 1", async () => {
    await expectZodError(
      sendReengagementEmail({
        to: "user@example.com",
        name: "Tarlan",
        daysSinceLastVisit: 0,
        unsubscribeUrl: "https://foodshare.club/unsub",
      } as never),
      "daysSinceLastVisit",
    );
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed generic replyTo", async () => {
    await expectZodError(
      sendGenericTemplateEmail({
        to: "user@example.com",
        slug: "custom",
        variables: { a: 1 },
        replyTo: "nope",
      }),
      "replyTo",
    );
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
  });

  it("rejects an empty preview slug", async () => {
    await expectZodError(previewTemplateEmail({ slug: "", variables: {} }), "slug");
    expect(previewDatabaseTemplateMock).not.toHaveBeenCalled();
  });

  it("rejects empty input for every schema-gated action without touching the send layer", async () => {
    // Wrapped in no-arg closures so each action's specific input type doesn't
    // fight function contravariance; `{} as never` is the malformed probe.
    const gated: Array<[string, () => Promise<unknown>]> = [
      ["sendWelcomeEmail", () => sendWelcomeEmail({} as never)],
      ["sendEmailVerification", () => sendEmailVerification({} as never)],
      ["sendPasswordResetEmail", () => sendPasswordResetEmail({} as never)],
      ["sendChatNotificationEmail", () => sendChatNotificationEmail({} as never)],
      ["sendNewListingEmail", () => sendNewListingEmail({} as never)],
      ["sendVolunteerWelcomeEmail", () => sendVolunteerWelcomeEmail({} as never)],
      ["sendCompleteProfileEmail", () => sendCompleteProfileEmail({} as never)],
      ["sendFirstShareTipsEmail", () => sendFirstShareTipsEmail({} as never)],
      ["sendMilestoneEmail", () => sendMilestoneEmail({} as never)],
      ["sendReengagementEmail", () => sendReengagementEmail({} as never)],
      ["sendFeedbackAlertEmail", () => sendFeedbackAlertEmail({} as never)],
      ["sendGenericTemplateEmail", () => sendGenericTemplateEmail({} as never)],
      ["previewTemplateEmail", () => previewTemplateEmail({} as never)],
    ];
    for (const [name, action] of gated) {
      let caught: unknown;
      try {
        await action();
      } catch (err) {
        caught = err;
      }
      expect(caught, `${name}({}) must throw`).toBeInstanceOf(ZodError);
    }
    expect(sendDatabaseTemplateEmailMock).not.toHaveBeenCalled();
    expect(previewDatabaseTemplateMock).not.toHaveBeenCalled();
  });
});

describe("database-email — envelope (valid input forwards the exact template call)", () => {
  it("forwards {to, slug, variables} for the welcome template and returns the result unwrapped", async () => {
    const result = await sendWelcomeEmail(validWelcome);
    expect(sendDatabaseTemplateEmailMock).toHaveBeenCalledTimes(1);
    expect(state.sendCalls[0]).toEqual({
      to: "user@example.com",
      slug: "welcome",
      variables: { name: "Tarlan" },
    });
    expect(result).toBe(state.sendResult);
  });

  it("applies the expiresIn default ('1 hour') for password reset", async () => {
    // expiresIn omitted on purpose: the runtime default must fill it in.
    await sendPasswordResetEmail({
      to: "user@example.com",
      name: "Tarlan",
      resetUrl: "https://foodshare.club/reset?t=***",
    } as never);
    expect(state.sendCalls[0].slug).toBe("password-reset");
    expect(state.sendCalls[0].variables).toMatchObject({ expiresIn: "1 hour" });
  });

  it("applies the new-listing defaults and routes as a food_listing email", async () => {
    await sendNewListingEmail({
      to: "user@example.com",
      recipientName: "Tarlan",
      listingTitle: "Sourdough",
      posterName: "Baker",
      listingUrl: "https://foodshare.club/thing/1",
    } as never);
    expect(state.sendCalls[0].slug).toBe("new-listing-nearby");
    expect(state.sendCalls[0].emailType).toBe("food_listing");
    expect(state.sendCalls[0].variables).toMatchObject({
      listingDescription: "",
      listingAddress: "Near you",
      listingType: "food",
      listingEmoji: "🍎",
    });
  });

  it("routes chat notifications and reengagement with their emailType and numeric defaults", async () => {
    await sendChatNotificationEmail({
      to: "user@example.com",
      recipientName: "R",
      senderName: "S",
      messagePreview: "Hello",
      chatUrl: "https://foodshare.club/chat",
    });
    expect(state.sendCalls[0].emailType).toBe("chat");
    expect(state.sendCalls[0].slug).toBe("chat-notification");

    await sendReengagementEmail({
      to: "user@example.com",
      name: "Tarlan",
      daysSinceLastVisit: 14,
      unsubscribeUrl: "https://foodshare.club/unsub",
    } as never);
    expect(state.sendCalls[1].emailType).toBe("newsletter");
    expect(state.sendCalls[1].variables).toMatchObject({
      newListingsNearby: 0,
      mealsSavedCommunity: 0,
      newMembersNearby: 0,
    });
  });

  it("forwards volunteer-welcome and first-share-tips with their fixed slugs", async () => {
    await sendVolunteerWelcomeEmail(validWelcome);
    await sendFirstShareTipsEmail(validWelcome);
    expect(state.sendCalls.map((call) => call.slug)).toEqual(["volunteer-welcome", "first-share-tips"]);
    expect(state.sendCalls.every((call) => call.emailType === undefined)).toBe(true);
  });

  it("applies the milestone defaults", async () => {
    await sendMilestoneEmail({
      to: "user@example.com",
      name: "Tarlan",
      milestoneName: "First share",
      milestoneDescription: "You shared food for the first time",
    } as never);
    expect(state.sendCalls[0].slug).toBe("milestone-celebration");
    expect(state.sendCalls[0].variables).toMatchObject({
      milestoneEmoji: "🏆",
      percentile: 10,
      nextMilestone: "Keep sharing to unlock your next achievement!",
    });
  });

  it("sends feedback alerts to ADMIN_EMAIL when set, else the support fallback", async () => {
    const original = process.env.ADMIN_EMAIL;
    try {
      delete process.env.ADMIN_EMAIL;
      const feedbackInput = {
        feedbackId: "fb-1",
        feedbackType: "bug",
        subject: "Broken link",
        submitterName: "Tarlan",
        submitterEmail: "tarlan@example.com",
        message: "The link 404s",
      };
      await sendFeedbackAlertEmail(feedbackInput as never);
      expect(state.sendCalls[0].to).toBe("support@foodshare.club");
      expect(state.sendCalls[0].emailType).toBe("feedback");
      expect(state.sendCalls[0].variables).toMatchObject({ feedbackEmoji: "📩" });
      expect(typeof state.sendCalls[0].variables.timestamp).toBe("string");
      expect(Number.isNaN(Date.parse(state.sendCalls[0].variables.timestamp as string))).toBe(false);

      process.env.ADMIN_EMAIL = "ops@foodshare.club";
      await sendFeedbackAlertEmail(feedbackInput as never);
      expect(state.sendCalls[1].to).toBe("ops@foodshare.club");
    } finally {
      if (original === undefined) {
        delete process.env.ADMIN_EMAIL;
      } else {
        process.env.ADMIN_EMAIL = original;
      }
    }
  });

  it("passes subject and replyTo through on the generic template call", async () => {
    await sendGenericTemplateEmail({
      to: "user@example.com",
      slug: "custom",
      variables: { a: 1 },
      subject: "Custom subject",
      replyTo: "reply@example.com",
    });
    expect(state.sendCalls[0]).toEqual({
      to: "user@example.com",
      slug: "custom",
      variables: { a: 1 },
      subject: "Custom subject",
      replyTo: "reply@example.com",
    });
  });

  it("delegates preview to previewDatabaseTemplate(slug, variables) and returns the result as-is", async () => {
    state.previewResult = { subject: "S", html: "<p>H</p>", text: "H", templateVersion: 1, source: "database" };
    const result = await previewTemplateEmail({ slug: "welcome", variables: { name: "Tarlan" } });
    expect(state.previewArgs).toEqual({ slug: "welcome", variables: { name: "Tarlan" } });
    expect(result).toBe(state.previewResult);

    state.previewResult = null;
    const missing = await previewTemplateEmail({ slug: "nope", variables: {} });
    expect(missing).toBeNull();
  });

  it("invalidates one cache entry with a slug, the whole cache without", async () => {
    const one = await invalidateTemplateCache("welcome");
    expect(one).toEqual({ success: true });
    expect(state.clearEntryCalls).toEqual(["welcome"]);
    expect(state.clearAllCalls).toBe(0);

    const all = await invalidateTemplateCache();
    expect(all).toEqual({ success: true });
    expect(state.clearAllCalls).toBe(1);
    expect(state.clearEntryCalls).toEqual(["welcome"]);
  });
});

describe("database-email — auth (no session surface exists; schema-gated only)", () => {
  it("runs every action with no session present and never consults supabase", async () => {
    await sendWelcomeEmail(validWelcome);
    await sendEmailVerification({ to: "user@example.com", verifyUrl: "https://foodshare.club/v?t=***" });
    await sendPasswordResetEmail({
      to: "user@example.com",
      name: "Tarlan",
      resetUrl: "https://foodshare.club/reset?t=***",
    } as never);
    await sendChatNotificationEmail({
      to: "user@example.com",
      recipientName: "R",
      senderName: "S",
      messagePreview: "Hi",
      chatUrl: "https://foodshare.club/chat",
    });
    await sendNewListingEmail({
      to: "user@example.com",
      recipientName: "R",
      listingTitle: "T",
      posterName: "P",
      listingUrl: "https://foodshare.club/thing/1",
    } as never);
    await sendVolunteerWelcomeEmail(validWelcome);
    await sendCompleteProfileEmail({ to: "user@example.com", name: "Tarlan" } as never);
    await sendFirstShareTipsEmail(validWelcome);
    await sendMilestoneEmail({
      to: "user@example.com",
      name: "Tarlan",
      milestoneName: "M",
      milestoneDescription: "D",
    } as never);
    await sendReengagementEmail({
      to: "user@example.com",
      name: "Tarlan",
      daysSinceLastVisit: 3,
      unsubscribeUrl: "https://foodshare.club/unsub",
    } as never);
    await sendFeedbackAlertEmail({
      feedbackId: "fb-1",
      feedbackType: "bug",
      subject: "S",
      submitterName: "T",
      submitterEmail: "t@example.com",
      message: "M",
    } as never);
    await sendGenericTemplateEmail({ to: "user@example.com", slug: "custom", variables: {} });
    await previewTemplateEmail({ slug: "welcome", variables: {} });
    await invalidateTemplateCache("welcome");

    expect(state.supabaseTouched).toBe(false);
    expect(sendDatabaseTemplateEmailMock).toHaveBeenCalledTimes(12);
  });
});

describe("database-email — error paths (failure results pass through unwrapped)", () => {
  it("returns a downstream failure envelope as-is, never a throw", async () => {
    state.sendResult = {
      success: false,
      error: "Template 'welcome' not found in database or React Email templates",
      source: "fallback",
    };
    const result = await sendWelcomeEmail(validWelcome);
    expect(result).toBe(state.sendResult);
    expect(result).toMatchObject({ success: false, source: "fallback" });
  });

  it("exposes ZodError issues that name the offending field for the caller", async () => {
    const error = await expectZodError(sendWelcomeEmail({ to: "bad", name: "Tarlan" } as never), "to");
    expect(Array.isArray(error.issues)).toBe(true);
    for (const issue of error.issues) {
      expect(Array.isArray(issue.path)).toBe(true);
      expect(typeof issue.message).toBe("string");
    }
  });
});
