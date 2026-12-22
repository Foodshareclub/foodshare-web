import { describe, expect, test } from "bun:test";
import { inviteeEmailFingerprint, isValidRefCode, recordReferralEvent, referralCodeForUserId } from "../referral";

describe("referral codes (t_b4ba9978)", () => {
  test("deterministic and 12 base36 chars", () => {
    const a = referralCodeForUserId("11111111-2222-3333-4444-555555555555");
    const b = referralCodeForUserId("11111111-2222-3333-4444-555555555555");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-z]{12}$/);
  });

  test("distinct users get distinct codes", () => {
    const a = referralCodeForUserId("aaaaaaaa-0000-0000-0000-000000000000");
    const b = referralCodeForUserId("bbbbbbbb-0000-0000-0000-000000000000");
    expect(a).not.toBe(b);
  });

  test("code does not leak the user id (PII-free)", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    const code = referralCodeForUserId(id);
    expect(code.includes(id)).toBe(false);
    expect(code.includes("11111111")).toBe(false);
  });

  test("isValidRefCode accepts 12 base36, rejects everything else", () => {
    expect(isValidRefCode("abc123def456")).toBe(true);
    expect(isValidRefCode("ABC123DEF456")).toBe(false);
    expect(isValidRefCode("short")).toBe(false);
    expect(isValidRefCode("abc123def4567")).toBe(false);
    expect(isValidRefCode("'")).toBe(false);
    expect(isValidRefCode(null)).toBe(false);
    expect(isValidRefCode(undefined)).toBe(false);
  });

  test("email fingerprint is 8 hex, case/whitespace-insensitive", () => {
    const a = inviteeEmailFingerprint("Friend@Example.com ");
    const b = inviteeEmailFingerprint("friend@example.com");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{8}$/);
  });

  test("recordReferralEvent injects default variant and never throws", async () => {
    let inserted: Record<string, unknown> | null = null;
    const fakeClient = {
      from: (_table: string) => ({
        insert: async (row: Record<string, unknown>) => {
          inserted = row;
          return { error: null };
        },
      }),
    };
    await recordReferralEvent(fakeClient as never, "u1", "referral_signup", { ref_code: "abc123def456" });
    expect(inserted).toMatchObject({ user_id: "u1", event_type: "referral_signup" });
    expect((inserted as unknown as { event_data: Record<string, unknown> }).event_data.variant).toBe("default");

    const throwing = {
      from: () => ({
        insert: () => {
          throw new Error("db down");
        },
      }),
    };
    await expect(recordReferralEvent(throwing as never, "u1", "referral_signup", {})).resolves.toBeUndefined();
  });
});
