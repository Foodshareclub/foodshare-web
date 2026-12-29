/**
 * Contract tests for the admin-email server actions
 * (src/app/actions/admin-email.ts).
 *
 * The contract pinned here:
 *  - auth boundary: every export funnels through guardAdmin() as its first
 *    statement. Unauthenticated -> { success:false, error:"Not authenticated" };
 *    signed-in non-admin -> { success:false, error:"Admin access required" }.
 *    Rejection precedes any API call and any cache invalidation. The REAL
 *    guardAdmin runs here (only the supabase transports are mocked), so the
 *    rejection strings are asserted from the guard's own behaviour, not
 *    fabricated by a mock.
 *  - envelope: the module-local ActionResult { success, data?, error?:string }.
 *    Void successes carry exactly { success:true }; failures exactly
 *    { success:false, error:string }. sendManualEmail success carries
 *    data.messageId ("" when the API omits it).
 *  - transport mapping: each action calls its *API twin with the exact
 *    arguments and maps result.error.message onto error; an absent or empty
 *    message falls back to the action's fixed string.
 *  - side effects on success: invalidateTag with the action's exact CACHE_TAGS
 *    set; no invalidation on any failure path.
 *  - pinned quirk: sendManualEmail with API success but no data falls through
 *    to the failure branch ("Failed to send manual email").
 *
 * The module's 10 exports are 8 action functions (runtime-pinned below) plus
 * the ManualEmailRequest / ActionResult types (compile-time pinned through
 * Parameters<> / ReturnType<> annotations, which go red under tsrs on drift).
 *
 * Companion coverage: admin-authz-ordering.test.ts pins guard-before-transport
 * for this module as source text; this file pins the behavioural envelope.
 * Reachability on origin/main f5d46b78: ProviderHealthMonitor.tsx,
 * AdminEmailTestClient.tsx, useEmailManagement.ts.
 * Test-only card: no action source edits.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

import { CACHE_TAGS } from "@/lib/data/cache-keys";

// ---------------------------------------------------------------------------
// Mock state
// ---------------------------------------------------------------------------

type ApiResult = { success: boolean; data?: unknown; error?: { code?: string; message?: string } };

const state = {
  user: null as { id: string } | null,
  userRoles: [] as Array<{ roles: { name: string } | { name: string }[] | null }>,
  apiResults: {} as Record<string, ApiResult>,
  apiCalls: [] as string[],
  apiArgs: {} as Record<string, unknown[]>,
  invalidatedTags: [] as string[],
};

const API_FNS = [
  "retryEmailAPI",
  "deleteQueuedEmailAPI",
  "sendManualEmailAPI",
  "resetProviderQuotaAPI",
  "updateProviderAvailabilityAPI",
  "resetCircuitBreakerAPI",
  "addToSuppressionListAPI",
  "removeFromSuppressionListAPI",
] as const;

// Supabase transports only: the real admin-check (guardAdmin / requireAdmin /
// getAdminAuth / checkUserIsAdmin) runs against these fakes, so the auth
// boundary is exercised end-to-end and its rejection strings asserted.
mock.module("@/lib/supabase/server", () => {
  const createMockAuthClient = () =>
    Promise.resolve({
      auth: {
        getUser: () => Promise.resolve({ data: { user: state.user }, error: null }),
      },
    });
  return {
    createClient: createMockAuthClient,
    createCachedClient: createMockAuthClient,
    createServerClient: createMockAuthClient,
  };
});

mock.module("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      if (table !== "user_roles") {
        throw new Error(`admin client must not reach table "${table}" in these tests`);
      }
      return {
        select: () => ({
          eq: () => Promise.resolve({ data: state.userRoles, error: null }),
        }),
      };
    },
  }),
}));

mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: (tag: string) => {
    state.invalidatedTags.push(tag);
  },
}));

mock.module("@/lib/api", () => {
  const mod: Record<string, unknown> = {};
  for (const name of API_FNS) {
    mod[name] = (...args: unknown[]) => {
      state.apiCalls.push(name);
      state.apiArgs[name] = args;
      return Promise.resolve(state.apiResults[name] ?? { success: true, data: {} });
    };
  }
  return mod;
});

const adminEmailModule = await import("@/app/actions/admin-email");
const {
  addToSuppressionList,
  deleteQueuedEmail,
  removeFromSuppressionList,
  resetCircuitBreaker,
  resetProviderQuota,
  retryEmail,
  sendManualEmail,
  updateProviderAvailability,
} = adminEmailModule;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const signOut = () => {
  state.user = null;
  state.userRoles = [];
};

const signIn = (roles: string[]) => {
  state.user = { id: "user-1" };
  state.userRoles = roles.map((name) => ({ roles: { name } }));
};

const asAdmin = () => signIn(["admin"]);
const asNonAdmin = () => signIn(["viewer"]);

beforeEach(() => {
  signOut();
  state.apiResults = {};
  state.apiCalls = [];
  state.apiArgs = {};
  state.invalidatedTags = [];
});

// ---------------------------------------------------------------------------
// Guard rejection — every export, unauthenticated and non-admin
// ---------------------------------------------------------------------------

type ActionSpec = {
  name: string;
  invoke: () => Promise<{ success: boolean; data?: unknown; error?: string }>;
  apiFn: (typeof API_FNS)[number];
  apiArgsExpected: unknown[];
  successTags: readonly string[];
  fallbackError: string;
};

const SPECS: ActionSpec[] = [
  {
    name: "retryEmail",
    invoke: () => retryEmail("q-1"),
    apiFn: "retryEmailAPI",
    apiArgsExpected: ["q-1"],
    successTags: [CACHE_TAGS.EMAIL_QUEUE],
    fallbackError: "Failed to retry email",
  },
  {
    name: "deleteQueuedEmail",
    invoke: () => deleteQueuedEmail("q-1"),
    apiFn: "deleteQueuedEmailAPI",
    apiArgsExpected: ["q-1"],
    successTags: [CACHE_TAGS.EMAIL_QUEUE],
    fallbackError: "Failed to delete queued email",
  },
  {
    name: "resetProviderQuota",
    invoke: () => resetProviderQuota("resend", "2026-12-27"),
    apiFn: "resetProviderQuotaAPI",
    apiArgsExpected: ["resend", "2026-12-27"],
    successTags: [CACHE_TAGS.PROVIDER_QUOTAS, CACHE_TAGS.PROVIDER_HEALTH, CACHE_TAGS.EMAIL_STATS],
    fallbackError: "Failed to reset provider quota",
  },
  {
    name: "updateProviderAvailability",
    invoke: () => updateProviderAvailability("brevo", false),
    apiFn: "updateProviderAvailabilityAPI",
    apiArgsExpected: ["brevo", false],
    successTags: [CACHE_TAGS.PROVIDER_HEALTH, CACHE_TAGS.EMAIL_HEALTH],
    fallbackError: "Failed to update availability",
  },
  {
    name: "resetCircuitBreaker",
    invoke: () => resetCircuitBreaker("mailersend"),
    apiFn: "resetCircuitBreakerAPI",
    apiArgsExpected: ["mailersend"],
    successTags: [CACHE_TAGS.PROVIDER_HEALTH, CACHE_TAGS.EMAIL_HEALTH],
    fallbackError: "Failed to reset circuit breaker",
  },
  {
    name: "addToSuppressionList",
    invoke: () => addToSuppressionList("dup@example.com", "bounce", "hard bounce"),
    apiFn: "addToSuppressionListAPI",
    apiArgsExpected: ["dup@example.com", "bounce", "hard bounce"],
    successTags: [CACHE_TAGS.EMAIL_STATS],
    fallbackError: "Failed to add to suppression list",
  },
  {
    name: "removeFromSuppressionList",
    invoke: () => removeFromSuppressionList("dup@example.com"),
    apiFn: "removeFromSuppressionListAPI",
    apiArgsExpected: ["dup@example.com"],
    successTags: [CACHE_TAGS.EMAIL_STATS],
    fallbackError: "Failed to remove from suppression list",
  },
];

for (const spec of SPECS) {
  describe(`${spec.name} (admin-email action)`, () => {
    it("rejects unauthenticated callers before any transport call", async () => {
      signOut();
      const res = await spec.invoke();
      expect(res).toStrictEqual({ success: false, error: "Not authenticated" });
      expect(state.apiCalls).toStrictEqual([]);
      expect(state.invalidatedTags).toStrictEqual([]);
    });

    it("rejects signed-in non-admin callers before any transport call", async () => {
      asNonAdmin();
      const res = await spec.invoke();
      expect(res).toStrictEqual({ success: false, error: "Admin access required" });
      expect(state.apiCalls).toStrictEqual([]);
      expect(state.invalidatedTags).toStrictEqual([]);
    });

    it("maps a transport failure message onto the envelope", async () => {
      asAdmin();
      state.apiResults[spec.apiFn] = { success: false, error: { code: "INTERNAL_ERROR", message: "boom" } };
      const res = await spec.invoke();
      expect(res).toStrictEqual({ success: false, error: "boom" });
      expect(state.invalidatedTags).toStrictEqual([]);
    });

    it("falls back to the fixed error string when the transport message is empty", async () => {
      asAdmin();
      state.apiResults[spec.apiFn] = { success: false, error: { code: "INTERNAL_ERROR", message: "" } };
      const res = await spec.invoke();
      expect(res).toStrictEqual({ success: false, error: spec.fallbackError });
      expect(state.invalidatedTags).toStrictEqual([]);
    });

    it("returns the void success envelope and invalidates exactly its tags", async () => {
      asAdmin();
      const res = await spec.invoke();
      expect(res).toStrictEqual({ success: true });
      expect(state.apiCalls).toStrictEqual([spec.apiFn]);
      expect(state.apiArgs[spec.apiFn]).toStrictEqual(spec.apiArgsExpected);
      expect(state.invalidatedTags).toStrictEqual([...spec.successTags]);
    });
  });
}

// ---------------------------------------------------------------------------
// sendManualEmail — the data-carrying export
// ---------------------------------------------------------------------------

describe("sendManualEmail (admin-email action)", () => {
  const request = { to: "user@example.com", subject: "Hello", html: "<p>Hi</p>", emailType: "newsletter" as const };

  it("rejects unauthenticated callers before any transport call", async () => {
    signOut();
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: false, error: "Not authenticated" });
    expect(state.apiCalls).toStrictEqual([]);
    expect(state.invalidatedTags).toStrictEqual([]);
  });

  it("rejects signed-in non-admin callers before any transport call", async () => {
    asNonAdmin();
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: false, error: "Admin access required" });
    expect(state.apiCalls).toStrictEqual([]);
    expect(state.invalidatedTags).toStrictEqual([]);
  });

  it("maps a transport failure message onto the envelope", async () => {
    asAdmin();
    state.apiResults.sendManualEmailAPI = { success: false, error: { code: "INTERNAL_ERROR", message: "boom" } };
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: false, error: "boom" });
    expect(state.invalidatedTags).toStrictEqual([]);
  });

  // sendManualEmail maps the failure message with a ternary, not `||`:
  // an empty message passes through as ""; the fixed string only fires when
  // the transport error object is absent (or success arrived without data).
  it("passes an empty transport message through as the empty string", async () => {
    asAdmin();
    state.apiResults.sendManualEmailAPI = { success: false, error: { code: "INTERNAL_ERROR", message: "" } };
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: false, error: "" });
    expect(state.invalidatedTags).toStrictEqual([]);
  });

  it("falls back to the fixed error string when the transport error object is absent", async () => {
    asAdmin();
    state.apiResults.sendManualEmailAPI = { success: false };
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: false, error: "Failed to send manual email" });
    expect(state.invalidatedTags).toStrictEqual([]);
  });

  it("returns { success:true, data:{messageId} } and invalidates queue + stats", async () => {
    asAdmin();
    state.apiResults.sendManualEmailAPI = { success: true, data: { messageId: "msg-1" } };
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: true, data: { messageId: "msg-1" } });
    expect(state.apiCalls).toStrictEqual(["sendManualEmailAPI"]);
    expect(state.apiArgs.sendManualEmailAPI).toStrictEqual([{ ...request, provider: undefined }]);
    expect(state.invalidatedTags).toStrictEqual([CACHE_TAGS.EMAIL_QUEUE, CACHE_TAGS.EMAIL_STATS]);
  });

  it("coerces a missing messageId to the empty string", async () => {
    asAdmin();
    state.apiResults.sendManualEmailAPI = { success: true, data: {} };
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: true, data: { messageId: "" } });
  });

  it("treats transport success without data as a failure (pinned quirk)", async () => {
    asAdmin();
    state.apiResults.sendManualEmailAPI = { success: true };
    const res = await sendManualEmail(request);
    expect(res).toStrictEqual({ success: false, error: "Failed to send manual email" });
    expect(state.invalidatedTags).toStrictEqual([]);
  });

  it("passes an explicit provider through to the transport", async () => {
    asAdmin();
    state.apiResults.sendManualEmailAPI = { success: true, data: { messageId: "msg-2" } };
    const res = await sendManualEmail({ ...request, provider: "resend" });
    expect(res).toStrictEqual({ success: true, data: { messageId: "msg-2" } });
    expect(state.apiArgs.sendManualEmailAPI).toStrictEqual([{ ...request, provider: "resend" }]);
  });
});

// ---------------------------------------------------------------------------
// Export surface + compile-time type pins
// ---------------------------------------------------------------------------

describe("module surface", () => {
  it("exports exactly the eight action functions (no runtime surface drift)", () => {
    const runtimeExports = Object.keys(adminEmailModule)
      .filter((key) => typeof (adminEmailModule as Record<string, unknown>)[key] === "function")
      .sort();
    expect(runtimeExports).toStrictEqual([
      "addToSuppressionList",
      "deleteQueuedEmail",
      "removeFromSuppressionList",
      "resetCircuitBreaker",
      "resetProviderQuota",
      "retryEmail",
      "sendManualEmail",
      "updateProviderAvailability",
    ]);
  });

  it("pins the ManualEmailRequest / ActionResult types through the signatures", async () => {
    asAdmin();
    // Parameters<typeof sendManualEmail>[0] is ManualEmailRequest: the
    // annotation goes red under tsrs if its shape drifts (required fields,
    // EmailType / EmailProvider unions).
    const request: Parameters<typeof sendManualEmail>[0] = {
      to: "types@example.com",
      subject: "typed",
      html: "<p/>",
      emailType: "announcement",
    };
    state.apiResults.sendManualEmailAPI = { success: true, data: { messageId: "m" } };
    const result = await sendManualEmail(request);
    // ReturnType is ActionResult<{ messageId:string }>: success boolean,
    // optional data.messageId string, optional error string.
    const successFlag: boolean = result.success;
    const messageId: string | undefined = result.data?.messageId;
    const errorMessage: string | undefined = result.error;
    expect(successFlag).toBe(true);
    expect(messageId).toBe("m");
    expect(errorMessage).toBeUndefined();
  });
});
