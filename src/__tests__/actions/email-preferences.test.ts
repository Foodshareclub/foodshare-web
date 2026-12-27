/**
 * Email Preferences Server Actions — envelope contract tests
 *
 * Covers the action envelope for src/app/actions/email-preferences.ts:
 *  - auth: saveEmailPreferences rejects unauthenticated callers
 *  - output envelope: success shape + profile_id/upsert routing
 *  - error paths: upsert failure -> { success:false, error }
 *
 * Mirrors the profile.test.ts supabase-server mock pattern, extended with a
 * from().upsert chain (this action writes via upsert, not rpc).
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";

const mockState = {
  user: null as { id: string; email: string } | null,
  upsertError: null as { message: string } | null,
  lastTable: null as string | null,
  lastUpsert: null as Record<string, unknown> | null,
};

mock.module("next/cache", () => ({
  revalidatePath: mock(() => {}),
  revalidateTag: mock(() => {}),
}));

// Shared mock server client. All three named exports must exist so the mock
// registry shape matches the real module across bun versions.
const createMockServerClient = () => ({
  auth: {
    getUser: mock(async () => ({ data: { user: mockState.user }, error: null })),
  },
  from: mock((table: string) => {
    mockState.lastTable = table;
    return {
      upsert: mock(async (row: Record<string, unknown>) => {
        mockState.lastUpsert = row;
        return mockState.upsertError ? { error: mockState.upsertError } : { error: null };
      }),
    };
  }),
});

mock.module("@/lib/supabase/server", () => ({
  createClient: mock(async () => createMockServerClient()),
  createCachedClient: mock(() => createMockServerClient()),
  createServerClient: mock(async () => createMockServerClient()),
}));

import { saveEmailPreferences } from "@/app/actions/email-preferences";

const validPrefs = {
  chat_notifications: true,
  food_listings_notifications: false,
  feedback_notifications: true,
  review_reminders: false,
  notification_frequency: "daily_digest" as const,
  quiet_hours_start: "22:00",
  quiet_hours_end: "07:00",
};

const reset = () => {
  mockState.user = null;
  mockState.upsertError = null;
  mockState.lastTable = null;
  mockState.lastUpsert = null;
};

describe("saveEmailPreferences envelope", () => {
  beforeEach(reset);

  it("rejects an unauthenticated caller without touching the table", async () => {
    const r = await saveEmailPreferences(validPrefs);
    expect(r.success).toBe(false);
    expect(r.error).toBe("Not authenticated");
    expect(mockState.lastUpsert).toBeNull();
  });

  it("saves preferences for an authenticated user", async () => {
    mockState.user = { id: "user-1", email: "a@b.c" };
    const r = await saveEmailPreferences(validPrefs);
    expect(r.success).toBe(true);
    expect(mockState.lastTable).toBe("email_preferences");
    expect(mockState.lastUpsert?.profile_id).toBe("user-1");
    expect(mockState.lastUpsert?.chat_notifications).toBe(true);
    expect(mockState.lastUpsert?.notification_frequency).toBe("daily_digest");
  });

  it("returns the error envelope on upsert failure", async () => {
    mockState.user = { id: "user-1", email: "a@b.c" };
    mockState.upsertError = { message: "db write failed" };
    const r = await saveEmailPreferences(validPrefs);
    expect(r.success).toBe(false);
    expect(r.error).toBe("db write failed");
  });
});
