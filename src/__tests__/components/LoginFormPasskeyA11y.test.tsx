/**
 * Accessibility regressions for the passkey button on the login form (t_5b881294).
 *
 * The Passkey Rubric asks that focus survive the OS prompt and that state
 * changes be announced. Both are DOM behaviours, so they are asserted against a
 * real render here rather than the static-markup i18n test (which cannot run the
 * probe effect that reveals the button, nor focus anything).
 *
 * The passkey driver, the auth hook, the OAuth config and the GPU background
 * layers are mocked, so this exercises LoginForm's own markup and state: the
 * button must stay focusable while the ceremony is pending (a natively
 * `disabled` button is blurred by the browser, dumping focus to <body>), and the
 * pending state must be announced through a polite live region.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// --- Mocks (registered before LoginForm is imported) ------------------------

mock.module("@/components/gpu/FloatingOrbs", () => ({ FloatingOrbs: () => null }));
mock.module("@/components/gpu/GradientBackground", () => ({ GradientBackground: () => null }));

// The ceremony is a promise this test resolves by hand, so "pending" is a state
// the test controls rather than a race.
let resolveCeremony: (outcome: { success: boolean; reason?: string }) => void;
const runPasskeyLogin = mock(
  () =>
    new Promise<{ success: boolean; reason?: string }>((resolve) => {
      resolveCeremony = resolve;
    }),
);

mock.module("@/lib/auth/passkey", () => ({
  browserSupportsWebAuthn: () => true,
  probePasskeyLoginAvailable: async () => true,
  supportsConditionalMediation: async () => false,
  runPasskeyLogin,
}));

mock.module("@/hooks/useAuth", () => ({
  useAuth: () => ({
    loginWithPassword: async () => ({ success: true }),
    loginWithProvider: async () => ({ success: true }),
    register: async () => ({ success: true }),
    authError: null,
    clearError: () => {},
    isAuth: false,
  }),
}));

mock.module("@/lib/config/oauth", () => ({
  OAUTH_PROVIDERS: { google: { enabled: false }, facebook: { enabled: false }, apple: { enabled: false } },
  hasEnabledProviders: () => false,
}));

// next-intl is globally mocked to return the key, but the returned function has
// no `.rich`; this form calls `t.rich` for the legal sentence. Provide it (the
// rendered legal text is irrelevant here) so the form renders at all.
mock.module("next-intl", () => ({
  useTranslations: () => {
    const t = (key: string) => key;
    t.rich = (key: string) => key;
    return t;
  },
  useLocale: () => "en",
}));

// framer-motion drives Web Animations that happy-dom cancels on unmount
// (AbortError) and that stall the frameloop. Render plain elements instead; the
// animation props are stripped so React does not warn about unknown DOM props.
mock.module("framer-motion", () => {
  const React = require("react");
  const MOTION_ONLY = new Set([
    "initial",
    "animate",
    "exit",
    "transition",
    "variants",
    "whileHover",
    "whileTap",
    "whileFocus",
    "whileInView",
    "whileDrag",
    "layout",
    "layoutId",
    "viewport",
    "custom",
    "inherit",
    "onAnimationStart",
    "onAnimationComplete",
    "onUpdate",
    "onDragStart",
    "onDragEnd",
    "onDrag",
    "drag",
    "dragConstraints",
    "dragElastic",
  ]);
  const strip = (props: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(props).filter(([key]) => !MOTION_ONLY.has(key)));
  const cache = new Map<string, React.ComponentType<Record<string, unknown>>>();
  const makeMotion = (tag: string) =>
    React.forwardRef((props: Record<string, unknown>, ref: React.Ref<unknown>) =>
      React.createElement(tag, { ...strip(props), ref }),
    );
  const motionProxy = new Proxy(
    {},
    {
      get: (_target, tag) => {
        const key = String(tag);
        if (!cache.has(key)) cache.set(key, makeMotion(key));
        return cache.get(key);
      },
    },
  );
  return {
    motion: motionProxy,
    m: motionProxy,
    LazyMotion: ({ children }: { children?: React.ReactNode }) => children ?? null,
    MotionConfig: ({ children }: { children?: React.ReactNode }) => children ?? null,
    domAnimation: {},
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => children ?? null,
  };
});

const { LoginForm } = await import("../../app/auth/login/LoginForm");

afterEach(cleanup);

/** The passkey button, once the probe effect has revealed it. next-intl is
 *  mocked to return the key, so the accessible name is the key itself. */
async function renderPasskeyButton(): Promise<HTMLElement> {
  render(<LoginForm />);
  return screen.findByRole("button", { name: "passkeyButton" });
}

/** Resolve the held ceremony and let the resulting state updates flush. */
async function settleCeremony(outcome: { success: boolean; reason?: string }): Promise<void> {
  await act(async () => {
    resolveCeremony(outcome);
  });
}

describe("passkey button accessibility (Passkey Rubric)", () => {
  test("the button is a real, keyboard-reachable <button> outside the submit path", async () => {
    const button = await renderPasskeyButton();
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("button");
    // Reachable: not removed from the tab order, not natively disabled at rest.
    expect(button.getAttribute("tabindex")).toBeNull();
    expect(button.hasAttribute("disabled")).toBe(false);
  });

  test("focus survives the OS prompt: the button is NOT disabled while pending", async () => {
    const button = await renderPasskeyButton();
    button.focus();
    expect(document.activeElement).toBe(button);

    fireEvent.click(button);
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("true"));
    await waitFor(() => expect(button.getAttribute("aria-busy")).toBe("true"));

    // The regression this card closes: a natively `disabled` button is blurred
    // by the browser, so focus would be dumped to <body> when the OS prompt
    // opens and never return. The button must stay focusable across the prompt.
    expect(button.hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(button);

    // Dismissal is silent: pending clears and focus is still on the button.
    await settleCeremony({ success: false, reason: "dismissed" });
    await waitFor(() => expect(button.getAttribute("aria-disabled")).toBe("false"));
    expect(document.activeElement).toBe(button);
  });

  test("the pending state is announced through a polite live region", async () => {
    const button = await renderPasskeyButton();
    const region = screen.getByRole("status");
    // Present before any pending content, so assistive tech registers it.
    expect(region.textContent).toBe("");

    fireEvent.click(button);
    await waitFor(() => expect(region.textContent).toBe("loggingIn"));

    await settleCeremony({ success: false, reason: "dismissed" });
    await waitFor(() => expect(region.textContent).toBe(""));
  });
});
