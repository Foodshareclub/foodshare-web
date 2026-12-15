/* oxlint-disable unicorn/no-thenable -- Supabase query builder mocks must be thenable. */
/**
 * Exchange review server actions — t_b20bf230 (blind-reveal flow)
 *
 * Covers the two actions added for the exchange-review card:
 * - getExchangeReviewState: completion gate via EXCHANGE_COMPLETION_MARKER,
 *   then the api-v1-reviews roomId-mode passthrough.
 * - submitExchangeReview: zod validation, CONFLICT passthrough (the
 *   already-reviewed acceptance path), success tracking.
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";

const ROOM = "3f7b9c1e-2a4d-4e6f-8a1b-2c3d4e5f6a7b";

const mockState = {
  user: { id: "user-1", email: "user@test.local" } as { id: string; email: string } | null,
  markerRows: [] as { id: string }[],
  markerError: null as { message: string } | null,
};

type MockApiOk<T> = { success: true; data: T };
type MockApiErr = {
  success: false;
  error: { code: string; message: string; userMessage: string; retryable: boolean };
};

const reviewsState: {
  getState: MockApiOk<{ items: Record<string, unknown>[]; revealed: boolean }> | MockApiErr;
  submit: MockApiOk<Record<string, unknown>> | MockApiErr;
} = {
  getState: { success: true, data: { items: [], revealed: false } },
  submit: { success: true, data: { id: "review-1" } },
};

// Mock next/cache
mock.module("next/cache", () => ({
  revalidatePath: mock(),
  revalidateTag: mock(),
  unstable_cache: (fn: (...args: unknown[]) => unknown) => fn,
  unstable_noStore: () => {},
  cacheLife: () => {},
  cacheTag: () => {},
}));

// Mock cache-keys
mock.module("@/lib/data/cache-keys", () => ({
  CACHE_TAGS: new Proxy({} as Record<string, unknown>, {
    get: (_t, prop) => {
      if (typeof prop === "string") {
        const staticTags: Record<string, string> = {
          CHATS: "chats",
          PROFILES: "profiles",
          PRODUCTS: "products",
        };
        return staticTags[prop] ?? ((id: unknown) => `${String(prop).toLowerCase()}-${id}`);
      }
      return "";
    },
  }),
  CACHE_DURATIONS: { SHORT: 60, MEDIUM: 300, LONG: 3600, CHATS: 30, CHAT_MESSAGES: 30 },
  CACHE_PROFILES: { DEFAULT: "default", INSTANT: { expire: 0 } },
  invalidateTag: mock(),
  logCacheOperation: () => {},
  getProductTags: () => [],
  getProfileTags: () => [],
  getForumTags: () => [],
  getChallengeTags: () => [],
  getNotificationTags: () => [],
  getAdminTags: () => [],
  getNewsletterTags: () => [],
  invalidateAdminCaches: () => {},
  getPostActivityTags: () => [],
  invalidatePostActivityCaches: mock(),
  invalidateNewsletterCaches: () => {},
  getEmailTags: () => [],
  invalidateEmailCaches: () => {},
}));

mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock(),
  invalidatePostActivityCaches: mock(),
}));

// Mock analytics — must include ALL exports to prevent global contamination
mock.module("@/app/actions/analytics", () => ({
  trackEvent: mock(() => Promise.resolve()),
  triggerAnalyticsSync: mock(() => Promise.resolve({ success: true, data: null })),
}));

mock.module("@/app/actions/post-activity", () => ({
  logPostActivity: mock(() => Promise.resolve({ success: true, data: null })),
  logPostView: mock(() => Promise.resolve({ success: true, data: null })),
  logPostContact: mock(() => Promise.resolve({ success: true, data: null })),
  logPostArrangement: mock(() => Promise.resolve({ success: true, data: null })),
  logArrangementCancelled: mock(() => Promise.resolve({ success: true, data: null })),
  logPostCollected: mock(() => Promise.resolve({ success: true, data: null })),
  logPostNotCollected: mock(() => Promise.resolve({ success: true, data: null })),
  logPostShared: mock(() => Promise.resolve({ success: true, data: null })),
  logAdminPostAction: mock(() => Promise.resolve({ success: true, data: null })),
  getPostActivityTimeline: mock(() => Promise.resolve({ success: true, data: null })),
  getUserPostActivitySummary: mock(() => Promise.resolve({ success: true, data: null })),
  getRecentPostActivities: mock(() => Promise.resolve({ success: true, data: null })),
  getPostActivityCounts: mock(() => Promise.resolve({ success: true, data: null })),
  bulkLogPostActivities: mock(() => Promise.resolve({ success: true, data: null })),
}));

mock.module("@/app/actions/email", () => ({
  previewEmailTemplate: mock(() => Promise.resolve({ success: true, data: null })),
  sendAdminEmail: mock(() => Promise.resolve({ success: true, data: null })),
  sendTestEmailDirect: mock(() => Promise.resolve({ success: true, data: null })),
}));

mock.module("@/lib/email/exchange-completion", () => ({
  sendExchangeCompletionEmail: mock(() => Promise.resolve({ success: true })),
}));

// Mock the chat API client (createRoomAPI/sendMessageAPI are unused here but
// chat.ts imports them at module load).
mock.module("@/lib/api/chat", () => ({
  createRoomAPI: mock(() => Promise.resolve({ success: true, data: null })),
  sendMessageAPI: mock(() => Promise.resolve({ success: true, data: null })),
}));

// Mock the reviews API client — the two exchange functions are the seam under
// test; everything else must be present because chat.ts imports the module.
const getExchangeReviewsAPIMock = mock((roomId: string) => {
  void roomId;
  return Promise.resolve(reviewsState.getState);
});
const submitExchangeReviewAPIMock = mock((input: unknown) => {
  void input;
  return Promise.resolve(reviewsState.submit);
});
mock.module("@/lib/api/reviews", () => ({
  formDataToReviewInput: mock(() => ({})),
  submitReviewAPI: mock(() => Promise.resolve({ success: true, data: null })),
  getExchangeReviewsAPI: getExchangeReviewsAPIMock,
  submitExchangeReviewAPI: submitExchangeReviewAPIMock,
}));

// Mock Supabase server — verifyAuth + the completion-marker query.
mock.module("@/lib/supabase/server", () => ({
  createClient: mock(() =>
    Promise.resolve({
      auth: {
        getUser: mock(() =>
          Promise.resolve({
            data: { user: mockState.user },
            error: mockState.user ? null : { message: "Not authenticated" },
          }),
        ),
      },
      from: mock(() => {
        const chain: Record<string, unknown> = {};
        chain.select = mock(() => chain);
        chain.eq = mock(() => chain);
        chain.limit = mock(() => Promise.resolve({ data: mockState.markerRows, error: mockState.markerError }));
        chain.single = mock(() => Promise.resolve({ data: null, error: null }));
        return chain;
      }),
    }),
  ),
}));

import { getExchangeReviewState, submitExchangeReview } from "@/app/actions/chat";

describe("getExchangeReviewState", () => {
  beforeEach(() => {
    mockState.user = { id: "user-1", email: "user@test.local" };
    mockState.markerRows = [];
    mockState.markerError = null;
    reviewsState.getState = { success: true, data: { items: [], revealed: false } };
    getExchangeReviewsAPIMock.mockClear();
  });

  it("rejects a non-uuid roomId", async () => {
    const result = await getExchangeReviewState("not-a-uuid");
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.code).toBe("VALIDATION_ERROR");
  });

  it("returns complete:false without calling the reviews API when the marker is absent", async () => {
    const result = await getExchangeReviewState(ROOM);
    expect(result.success && result.data.complete).toBe(false);
    expect(result.success && result.data.items).toEqual([]);
    expect(getExchangeReviewsAPIMock).not.toHaveBeenCalled();
  });

  it("returns the blind-reveal state when the exchange is complete", async () => {
    mockState.markerRows = [{ id: "marker-1" }];
    const myRow = {
      id: "review-1",
      roomId: ROOM,
      reviewerId: "user-1",
      revieweeId: "user-2",
      rating: 5,
      feedback: null,
      createdAt: "2026-12-15T00:00:00Z",
    };
    reviewsState.getState = { success: true, data: { items: [myRow], revealed: false } };

    const result = await getExchangeReviewState(ROOM);
    expect(result.success && result.data.complete).toBe(true);
    expect(result.success && result.data.items).toHaveLength(1);
    expect(result.success && result.data.revealed).toBe(false);
    expect(getExchangeReviewsAPIMock).toHaveBeenCalledWith(ROOM);
  });

  it("maps an API failure to a server-action error", async () => {
    mockState.markerRows = [{ id: "marker-1" }];
    reviewsState.getState = {
      success: false,
      error: { code: "NETWORK_ERROR", message: "boom", userMessage: "boom", retryable: true },
    };

    const result = await getExchangeReviewState(ROOM);
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.code).toBe("NETWORK_ERROR");
  });
});

describe("submitExchangeReview", () => {
  beforeEach(() => {
    mockState.user = { id: "user-1", email: "user@test.local" };
    reviewsState.submit = { success: true, data: { id: "review-1" } };
    submitExchangeReviewAPIMock.mockClear();
  });

  it("rejects rating 0", async () => {
    const result = await submitExchangeReview({ roomId: ROOM, rating: 0 });
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.code).toBe("VALIDATION_ERROR");
    expect(submitExchangeReviewAPIMock).not.toHaveBeenCalled();
  });

  it("rejects rating 6", async () => {
    const result = await submitExchangeReview({ roomId: ROOM, rating: 6 });
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects feedback longer than 500 chars", async () => {
    const result = await submitExchangeReview({ roomId: ROOM, rating: 4, feedback: "x".repeat(501) });
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.code).toBe("VALIDATION_ERROR");
  });

  it("rejects a non-uuid roomId", async () => {
    const result = await submitExchangeReview({ roomId: "nope", rating: 4 });
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.code).toBe("VALIDATION_ERROR");
  });

  it("submits the validated input (no revieweeId/postId — server derives it)", async () => {
    const result = await submitExchangeReview({ roomId: ROOM, rating: 5, feedback: "Great" });
    expect(result.success).toBe(true);
    expect(submitExchangeReviewAPIMock).toHaveBeenCalledWith({ roomId: ROOM, rating: 5, feedback: "Great" });
  });

  it("passes CONFLICT through so the client refetches the already-reviewed state", async () => {
    reviewsState.submit = {
      success: false,
      error: {
        code: "CONFLICT",
        message: "You have already reviewed this exchange",
        userMessage: "",
        retryable: false,
      },
    };

    const result = await submitExchangeReview({ roomId: ROOM, rating: 4 });
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.code).toBe("CONFLICT");
  });
});
