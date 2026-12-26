import { describe, expect, test } from "bun:test";
import { summarizeReferralFunnel } from "../referral-funnel";
import type { ReferralFunnelEventRow } from "../referral-funnel";

function row(
  userId: string,
  eventType: string,
  data: Record<string, unknown> | null,
  createdAt = "2026-12-01T00:00:00Z",
): ReferralFunnelEventRow {
  return {
    user_id: userId,
    event_type: eventType,
    event_data: data as ReferralFunnelEventRow["event_data"],
    created_at: createdAt,
  };
}

describe("summarizeReferralFunnel (t_b4ba9978)", () => {
  test("counts the funnel: invites per event, distinct signup/claim users", () => {
    const events = [
      row("inviter", "referral_invite_sent", { ref_code: "aaa111222333", invitee: "fp1" }),
      row("inviter", "referral_invite_sent", { ref_code: "aaa111222333", invitee: "fp2" }),
      row("u1", "referral_signup", { ref_code: "aaa111222333" }),
      row("u1", "referral_signup", { ref_code: "aaa111222333" }, "2026-12-02T00:00:00Z"), // repeat login re-emit
      row("u2", "referral_signup", { ref_code: "bbb111222333" }),
    ];
    const summary = summarizeReferralFunnel(events, new Set(["u1"]), 90);
    expect(summary.invitesSent).toBe(2);
    expect(summary.signups).toBe(2); // u1 deduped across re-emits
    expect(summary.firstClaims).toBe(1); // u1 via arranged share
    expect(summary.steps.map((s) => s.count)).toEqual([2, 2, 1]);
    expect(summary.steps[1].dropoff).toBe(0);
    expect(summary.steps[2].dropoff).toBeCloseTo(0.5);
  });

  test("first claim unions event source with arranged shares, scoped to referred cohort", () => {
    const events = [
      row("u1", "referral_signup", { ref_code: "aaa111222333" }),
      row("u2", "referral_first_claim", { ref_code: "bbb111222333" }),
    ];
    // u3 has an arranged share but no signup event → not in the referred cohort
    const summary = summarizeReferralFunnel(events, new Set(["u1", "u3"]), 90);
    expect(summary.firstClaims).toBe(2); // u1 via arranged (cohort member) + u2 via event; u3 excluded
    const noArranged = summarizeReferralFunnel(events, new Set(), 90);
    expect(noArranged.firstClaims).toBe(1); // u2 via event only
  });

  test("claims attributed to the user's earliest signup row", () => {
    const events = [
      row("u1", "referral_signup", { ref_code: "code_late", variant: "b" }, "2026-12-05T00:00:00Z"),
      row("u1", "referral_signup", { ref_code: "code_early", variant: "a" }, "2026-12-01T00:00:00Z"),
    ];
    const summary = summarizeReferralFunnel(events, new Set(["u1"]), 90);
    expect(summary.byRefCode.find((s) => s.key === "code_early")?.claims).toBe(1);
    expect(summary.byVariant.find((s) => s.key === "a")?.claims).toBe(1);
  });

  test("empty window yields zeroed funnel, no slices", () => {
    const summary = summarizeReferralFunnel([], new Set(), 90);
    expect(summary).toMatchObject({ invitesSent: 0, signups: 0, firstClaims: 0 });
    expect(summary.steps.map((s) => s.count)).toEqual([0, 0, 0]);
    expect(summary.byRefCode).toEqual([]);
    expect(summary.byVariant).toEqual([]);
  });

  test("missing event_data fields fold into unknown/default buckets", () => {
    const events = [row("u1", "referral_signup", null)];
    const summary = summarizeReferralFunnel(events, new Set(["u1"]), 30);
    expect(summary.byRefCode[0]).toMatchObject({ key: "unknown", signups: 1, claims: 1 });
    expect(summary.byVariant[0]).toMatchObject({ key: "default", signups: 1, claims: 1 });
  });

  test("summary carries no user ids or PII", () => {
    const events = [
      row("11111111-2222-3333-4444-555555555555", "referral_invite_sent", {
        ref_code: "aaa111222333",
        invitee: "deadbeef",
      }),
      row("11111111-2222-3333-4444-555555555555", "referral_signup", { ref_code: "aaa111222333" }),
    ];
    const summary = summarizeReferralFunnel(events, new Set(), 90);
    const serialized = JSON.stringify(summary);
    expect(serialized.includes("11111111-2222-3333-4444-555555555555")).toBe(false);
    expect(serialized.includes("deadbeef")).toBe(false);
  });
});
