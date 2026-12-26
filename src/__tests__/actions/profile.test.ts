/**
 * Profile Server Actions Tests
 * Unit tests for the food-safety training acknowledgement action (t_9645d8f0)
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";

import { acknowledgeFoodSafetyTrainingAction } from "@/app/actions/profile";

const mockState = {
  user: null as { id: string; email: string } | null,
  authError: null as { message: string } | null,
  rpcError: null as { message: string } | null,
  lastRpcFn: null as string | null,
};

mock.module("next/cache", () => ({
  revalidatePath: mock(() => {}),
  revalidateTag: mock(() => {}),
}));

mock.module("@/lib/data/cache-invalidation", () => ({
  invalidateTag: mock(() => {}),
}));

mock.module("@/app/actions/analytics", () => ({
  trackEvent: mock(async () => {}),
}));

// Shared mock client for every server-client variant. All three named exports
// (createClient/createCachedClient/createServerClient) must exist so the mock
// registry shape matches the real module across bun versions.
const createMockServerClient = () => ({
  auth: {
    getUser: mock(async () => ({
      data: { user: mockState.user },
      error: mockState.authError,
    })),
  },
  rpc: mock(async (fn: string) => {
    mockState.lastRpcFn = fn;
    if (mockState.rpcError) {
      return { data: null, error: mockState.rpcError };
    }
    return { data: null, error: null };
  }),
});

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => createMockServerClient()),
  createCachedClient: mock(() => createMockServerClient()),
  createServerClient: mock(async () => createMockServerClient()),
}));

describe("acknowledgeFoodSafetyTrainingAction", () => {
  beforeEach(() => {
    mockState.user = null;
    mockState.authError = null;
    mockState.rpcError = null;
    mockState.lastRpcFn = null;
  });

  it("rejects unauthenticated callers without calling the RPC", async () => {
    mockState.authError = { message: "Not authenticated" };

    const result = await acknowledgeFoodSafetyTrainingAction();

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("UNAUTHORIZED");
    }
    expect(mockState.lastRpcFn).toBeNull();
  });

  it("calls mark_food_safety_training_acknowledged for a signed-in volunteer", async () => {
    mockState.user = { id: "user-1", email: "volunteer@example.com" };

    const result = await acknowledgeFoodSafetyTrainingAction();

    expect(mockState.lastRpcFn).toBe("mark_food_safety_training_acknowledged");
    expect(result.success).toBe(true);
  });

  it("maps an RPC failure to a DATABASE_ERROR result", async () => {
    mockState.user = { id: "user-1", email: "volunteer@example.com" };
    mockState.rpcError = { message: "function not found" };

    const result = await acknowledgeFoodSafetyTrainingAction();

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("DATABASE_ERROR");
      expect(result.error.message).toContain("function not found");
    }
  });
});
