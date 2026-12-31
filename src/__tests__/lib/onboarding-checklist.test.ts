import { describe, expect, test } from "bun:test";

import {
  type ChecklistStageInputs,
  deriveChecklistState,
  resolveNudgeVariant,
  shouldRenderNudge,
} from "@/lib/onboarding/checklist";

function baseInputs(overrides: Partial<ChecklistStageInputs> = {}): ChecklistStageInputs {
  return {
    firstName: null,
    nickname: null,
    secondName: null,
    addressCount: 0,
    postCount: 0,
    notificationPreferences: null,
    onboardingCompleted: false,
    ...overrides,
  };
}

describe("deriveChecklistState", () => {
  test("empty member: no stage complete", () => {
    const state = deriveChecklistState(baseInputs());
    expect(state.profileComplete).toBe(false);
    expect(state.locationComplete).toBe(false);
    expect(state.firstActionComplete).toBe(false);
    expect(state.allComplete).toBe(false);
    expect(state.optedOut).toBe(false);
  });

  test("profile stage: any non-empty name field counts, whitespace does not", () => {
    expect(deriveChecklistState(baseInputs({ firstName: "Tarlan" })).profileComplete).toBe(true);
    expect(deriveChecklistState(baseInputs({ nickname: "T" })).profileComplete).toBe(true);
    expect(deriveChecklistState(baseInputs({ secondName: "K." })).profileComplete).toBe(true);
    expect(deriveChecklistState(baseInputs({ firstName: "   " })).profileComplete).toBe(false);
    expect(deriveChecklistState(baseInputs({ firstName: "", nickname: "" })).profileComplete).toBe(false);
  });

  test("location stage: driven by user_addresses row count", () => {
    expect(deriveChecklistState(baseInputs({ addressCount: 1 })).locationComplete).toBe(true);
    expect(deriveChecklistState(baseInputs({ addressCount: 0 })).locationComplete).toBe(false);
  });

  test("first-action stage: driven by post count", () => {
    expect(deriveChecklistState(baseInputs({ postCount: 1 })).firstActionComplete).toBe(true);
    expect(deriveChecklistState(baseInputs({ postCount: 0 })).firstActionComplete).toBe(false);
  });

  test("allComplete only when all three stages complete", () => {
    expect(deriveChecklistState(baseInputs({ firstName: "T", addressCount: 1, postCount: 2 })).allComplete).toBe(true);
    expect(deriveChecklistState(baseInputs({ firstName: "T", addressCount: 1, postCount: 0 })).allComplete).toBe(false);
  });

  test("opt-out reads the notification_preferences key, true only", () => {
    expect(
      deriveChecklistState(baseInputs({ notificationPreferences: { onboarding_nudge_opt_out: true } })).optedOut,
    ).toBe(true);
    expect(
      deriveChecklistState(baseInputs({ notificationPreferences: { onboarding_nudge_opt_out: false } })).optedOut,
    ).toBe(false);
    expect(deriveChecklistState(baseInputs({ notificationPreferences: { messages: true } })).optedOut).toBe(false);
    expect(deriveChecklistState(baseInputs({ notificationPreferences: null })).optedOut).toBe(false);
  });

  test("onboarding_completed passes through untouched", () => {
    expect(deriveChecklistState(baseInputs({ onboardingCompleted: true })).onboardingCompleted).toBe(true);
  });
});

describe("resolveNudgeVariant", () => {
  test("deterministic: same user id always yields the same variant", () => {
    const id = "550e8400-e29b-41d4-a716-446655440000";
    const first = resolveNudgeVariant(id);
    for (let i = 0; i < 50; i += 1) {
      expect(resolveNudgeVariant(id)).toBe(first);
    }
  });

  test("returns only 0 or 1 across a sample of ids", () => {
    for (let i = 0; i < 500; i += 1) {
      const v = resolveNudgeVariant(`user-${i}-uuid`);
      expect(v === 0 || v === 1).toBe(true);
    }
  });

  test("split is roughly balanced over a large sample", () => {
    let ones = 0;
    const n = 10000;
    for (let i = 0; i < n; i += 1) {
      if (resolveNudgeVariant(`member-${i}`) === 1) ones += 1;
    }
    const ratio = ones / n;
    // FNV-1a mod 2 on synthetic ids: allow a wide band, catch a broken hash.
    expect(ratio).toBeGreaterThan(0.35);
    expect(ratio).toBeLessThan(0.65);
  });
});

describe("shouldRenderNudge", () => {
  const complete = deriveChecklistState(baseInputs({ firstName: "T", addressCount: 1, postCount: 1 }));
  const incomplete = deriveChecklistState(baseInputs());

  test("control arm never renders", () => {
    expect(shouldRenderNudge(incomplete, 0)).toBe(false);
    expect(shouldRenderNudge(complete, 0)).toBe(false);
  });

  test("treatment arm renders unless opted out", () => {
    expect(shouldRenderNudge(incomplete, 1)).toBe(true);
  });

  test("opted-out treatment member never renders", () => {
    const optedOut = deriveChecklistState(baseInputs({ notificationPreferences: { onboarding_nudge_opt_out: true } }));
    expect(shouldRenderNudge(optedOut, 1)).toBe(false);
  });
});
