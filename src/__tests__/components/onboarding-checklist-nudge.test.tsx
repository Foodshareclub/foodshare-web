import { afterEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import { OnboardingChecklistNudge } from "@/components/onboarding/OnboardingChecklistNudge";
import type { ChecklistState } from "@/lib/onboarding/checklist";

const mockComplete = mock(async () => ({ success: true }) as { success: boolean });
const mockOptOut = mock(async () => ({ success: true }) as { success: boolean });

mock.module("next-intl", () => ({
  useTranslations: () => (key: string) => key,
}));

mock.module("@/app/actions/profile", () => ({
  completeOnboardingAction: mockComplete,
}));

mock.module("@/app/actions/onboarding-nudge", () => ({
  setOnboardingNudgeOptOut: mockOptOut,
}));

afterEach(() => {
  cleanup();
  mockComplete.mockClear();
  mockOptOut.mockClear();
  mockComplete.mockImplementation(async () => ({ success: true }));
  mockOptOut.mockImplementation(async () => ({ success: true }));
});

function state(overrides: Partial<ChecklistState> = {}): ChecklistState {
  return {
    profileComplete: false,
    locationComplete: false,
    firstActionComplete: false,
    allComplete: false,
    optedOut: false,
    onboardingCompleted: false,
    ...overrides,
  };
}

describe("OnboardingChecklistNudge", () => {
  test("incomplete member: renders all three steps with CTAs", () => {
    render(<OnboardingChecklistNudge initialState={state()} />);
    expect(screen.getByText("step_profile")).toBeTruthy();
    expect(screen.getByText("step_location")).toBeTruthy();
    expect(screen.getByText("step_first_action")).toBeTruthy();
    expect(screen.getAllByText("cta_profile").length).toBe(1);
    expect(screen.getAllByText("cta_location").length).toBe(1);
    expect(screen.getAllByText("cta_first_action").length).toBe(1);
  });

  test("completed stages show no CTA and no completion write while incomplete", async () => {
    render(<OnboardingChecklistNudge initialState={state({ profileComplete: true, locationComplete: true })} />);
    expect(screen.queryByText("cta_profile")).toBeNull();
    expect(screen.queryByText("cta_location")).toBeNull();
    expect(screen.getAllByText("cta_first_action").length).toBe(1);
    await waitFor(() => {
      expect(mockComplete).not.toHaveBeenCalled();
    });
  });

  test("all stages complete + flag unset: fires completeOnboardingAction exactly once", async () => {
    render(<OnboardingChecklistNudge initialState={state({ allComplete: true })} />);
    await waitFor(() => {
      expect(mockComplete).toHaveBeenCalledTimes(1);
    });
    // Success path dismisses the nudge after the write.
    await waitFor(() => {
      expect(screen.queryByText("step_profile")).toBeNull();
    });
  });

  test("all complete but flag already set: no completion write", async () => {
    render(<OnboardingChecklistNudge initialState={state({ allComplete: true, onboardingCompleted: true })} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(mockComplete).not.toHaveBeenCalled();
  });

  test("opt-out button: persists opt-out and hides the nudge", async () => {
    render(<OnboardingChecklistNudge initialState={state()} />);
    fireEvent.click(screen.getByLabelText("opt_out"));
    await waitFor(() => {
      expect(mockOptOut).toHaveBeenCalledWith(true);
    });
    await waitFor(() => {
      expect(screen.queryByText("step_profile")).toBeNull();
    });
  });

  test("opt-out failure keeps the nudge visible", async () => {
    mockOptOut.mockImplementation(async () => ({ success: false }));
    render(<OnboardingChecklistNudge initialState={state()} />);
    fireEvent.click(screen.getByLabelText("opt_out"));
    await waitFor(() => {
      expect(mockOptOut).toHaveBeenCalledWith(true);
    });
    expect(screen.getByText("step_profile")).toBeTruthy();
  });
});
