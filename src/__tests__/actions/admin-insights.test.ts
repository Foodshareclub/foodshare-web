/**
 * Admin AI Insights Server Actions — envelope contract tests
 *
 * Covers the action envelope for src/app/actions/admin-insights.ts:
 *  - auth: every action rejects unauthenticated / non-admin callers
 *    (requireAdmin throws before any AI work happens)
 *  - output envelope: success shapes per action
 *  - error paths: AI/service failures are classified into the
 *    { success:false, errorType, retryAfterSeconds } envelope
 *
 * Mirrors the admin-check mock pattern from newsletter.test.ts and the
 * isolated-mock-state style from admin.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, mock } from "bun:test";

const mockState = {
  isAdmin: false,
  userId: null as string | null,
  insightError: null as Error | null,
  useDeep: false,
};

// Auth gate — requireAdmin throws "Not authenticated" (no session) or
// "Admin access required" (session but no admin role), matching admin-check.ts.
mock.module("@/lib/data/admin-check", () => ({
  requireAdmin: mock(() => {
    if (!mockState.userId) throw new Error("Not authenticated");
    if (!mockState.isAdmin) throw new Error("Admin access required");
    return Promise.resolve(mockState.userId);
  }),
  guardAdmin: mock(() =>
    Promise.resolve(
      mockState.isAdmin && mockState.userId
        ? { ok: true as const, adminId: mockState.userId }
        : { ok: false as const, error: "Admin access required" },
    ),
  ),
  checkUserIsAdmin: mock(() =>
    Promise.resolve({
      isAdmin: mockState.isAdmin,
      isSuperAdmin: false,
      roles: mockState.isAdmin ? ["admin"] : [],
      userId: mockState.userId,
    }),
  ),
}));

// AI insights data layer — controlled per-test.
mock.module("@/lib/data/admin-insights", () => ({
  getGrokInsights: mock(() =>
    mockState.insightError ? Promise.reject(mockState.insightError) : Promise.resolve("insight text"),
  ),
  getDeepAnalysis: mock(() => Promise.resolve("deep insight")),
  getSuggestedQuestions: mock(() => Promise.resolve(["suggested question"])),
  clearInsightCache: mock(() => {}),
  getRateLimiterStatus: mock(() => ({ circuitState: "CLOSED", failures: 0, queueLength: 0 })),
  resetCircuitBreaker: mock(() => {}),
  shouldUseDeepAnalysis: mock(() => mockState.useDeep),
}));

import {
  clearInsights,
  getAiServiceStatus,
  getGrokInsight,
  getInsightSuggestions,
  resetAiService,
} from "@/app/actions/admin-insights";

const asAdmin = () => {
  mockState.isAdmin = true;
  mockState.userId = "admin-1";
};

const reset = () => {
  mockState.isAdmin = false;
  mockState.userId = null;
  mockState.insightError = null;
  mockState.useDeep = false;
};

describe("admin-insights action envelope", () => {
  beforeEach(reset);
  afterEach(reset);

  describe("auth", () => {
    it("getGrokInsight rejects an unauthenticated caller", async () => {
      const r = await getGrokInsight("how are we doing?");
      expect(r.success).toBe(false);
    });

    it("getGrokInsight rejects a non-admin caller", async () => {
      mockState.userId = "user-1";
      const r = await getGrokInsight("how are we doing?");
      expect(r.success).toBe(false);
    });

    it("clearInsights rejects an unauthenticated caller", async () => {
      const r = await clearInsights();
      expect(r.success).toBe(false);
    });

    it("getAiServiceStatus rejects an unauthenticated caller", async () => {
      const r = await getAiServiceStatus();
      expect(r.circuitState).toBe("UNKNOWN");
      expect(r.isHealthy).toBe(false);
    });

    it("resetAiService rejects an unauthenticated caller", async () => {
      const r = await resetAiService();
      expect(r.success).toBe(false);
    });

    it("getInsightSuggestions falls back to defaults for an unauthenticated caller", async () => {
      const r = await getInsightSuggestions();
      expect(Array.isArray(r)).toBe(true);
      expect(r.length).toBeGreaterThan(0);
    });
  });

  describe("success envelope", () => {
    it("getGrokInsight returns an insight for an admin", async () => {
      asAdmin();
      const r = await getGrokInsight("how are we doing?");
      expect(r.success).toBe(true);
      expect(typeof r.insight).toBe("string");
    });

    it("getGrokInsight routes to deep analysis when flagged", async () => {
      asAdmin();
      mockState.useDeep = true;
      const r = await getGrokInsight("analyze churn");
      expect(r.success).toBe(true);
      expect(typeof r.insight).toBe("string");
    });

    it("clearInsights succeeds for an admin", async () => {
      asAdmin();
      const r = await clearInsights();
      expect(r.success).toBe(true);
    });

    it("getAiServiceStatus returns live status for an admin", async () => {
      asAdmin();
      const r = await getAiServiceStatus();
      expect(r.circuitState).toBe("CLOSED");
      expect(r.isHealthy).toBe(true);
    });

    it("resetAiService succeeds for an admin", async () => {
      asAdmin();
      const r = await resetAiService();
      expect(r.success).toBe(true);
      expect(typeof r.message).toBe("string");
    });

    it("getInsightSuggestions returns suggestions for an admin", async () => {
      asAdmin();
      const r = await getInsightSuggestions();
      expect(r).toEqual(["suggested question"]);
    });
  });

  describe("error-path classification", () => {
    it("classifies rate-limit failures", async () => {
      asAdmin();
      mockState.insightError = new Error("rate limit exceeded");
      const r = await getGrokInsight("q");
      expect(r.success).toBe(false);
      expect(r.errorType).toBe("rate_limit");
      expect(r.retryAfterSeconds).toBe(10);
    });

    it("classifies circuit-open failures with the wait time", async () => {
      asAdmin();
      mockState.insightError = new Error("circuit open, retry in 30 seconds");
      const r = await getGrokInsight("q");
      expect(r.errorType).toBe("circuit_open");
      expect(r.retryAfterSeconds).toBe(30);
    });

    it("classifies timeout failures", async () => {
      asAdmin();
      mockState.insightError = new Error("request timed out");
      const r = await getGrokInsight("q");
      expect(r.errorType).toBe("timeout");
      expect(r.retryAfterSeconds).toBe(5);
    });

    it("classifies api-key/configuration failures", async () => {
      asAdmin();
      mockState.insightError = new Error("invalid api key");
      const r = await getGrokInsight("q");
      expect(r.errorType).toBe("api_error");
    });
  });
});
