import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

mock.module("next-intl", () => ({
  useTranslations: () => (key: string) => {
    const translations: Record<string, string> = {
      "banner.ariaLabel": "Cookie consent",
      "banner.title": "Your cookie choices",
      "banner.body": "We use essential cookies.",
      "banner.acceptAll": "Accept all",
      "banner.essentialOnly": "Essential only",
      "banner.withdraw": "Withdraw consent",
      "footer.settings": "Cookie settings",
    };
    return translations[key] ?? key;
  },
}));

// The real consent lib runs against happy-dom + a mocked fetch; no
// mock.module on the lib itself (it would leak into sibling test files).
const fetchCalls: { url: string; body: Record<string, unknown> }[] = [];
beforeEach(() => {
  window.localStorage.clear();
  fetchCalls.length = 0;
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const parsed = JSON.parse(String(init?.body));
    fetchCalls.push({ url: String(url), body: parsed });
    if (String(url).includes("/withdraw")) {
      return new Response(JSON.stringify({ success: true, data: { withdrawn: true, receiptId: null } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    return new Response(JSON.stringify({ success: true, data: { receiptId: "cr_test123", recorded: true } }), {
      status: 201,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  mock.restore();
});

const { ConsentBanner } = await import("@/components/consent/ConsentBanner");

describe("ConsentBanner", () => {
  test("shown with both choices when undecided", () => {
    render(<ConsentBanner />);
    expect(screen.getByText("Your cookie choices")).toBeTruthy();
    expect(screen.getByText("Accept all")).toBeTruthy();
    expect(screen.getByText("Essential only")).toBeTruthy();
  });

  test("Accept all records analytics+marketing on the ledger and hides", async () => {
    render(<ConsentBanner />);
    fireEvent.click(screen.getByText("Accept all"));
    await waitFor(() => expect(fetchCalls.length).toBe(1));
    expect(fetchCalls[0]?.url).toContain("/functions/v1/api-v1-consent/record");
    expect(fetchCalls[0]?.body.purposes).toEqual({ essential: true, analytics: true, marketing: true });
    await waitFor(() => expect(screen.queryByText("Your cookie choices")).toBeNull());
  });

  test("Essential only records rejection of analytics", async () => {
    render(<ConsentBanner />);
    fireEvent.click(screen.getByText("Essential only"));
    await waitFor(() => expect(fetchCalls.length).toBe(1));
    expect(fetchCalls[0]?.body.purposes).toEqual({ essential: true, analytics: false, marketing: false });
  });

  test("hidden on mount when a decision already exists", () => {
    window.localStorage.setItem(
      "fs.consent.v1",
      JSON.stringify({
        purposes: { essential: true, analytics: true },
        policyVersion: "2026-12-22",
        receiptId: "cr_old",
        decidedAt: new Date().toISOString(),
        withdrawnAt: null,
      }),
    );
    render(<ConsentBanner />);
    expect(screen.queryByText("Your cookie choices")).toBeNull();
  });

  test("settings event re-opens the banner with the withdraw option", async () => {
    window.localStorage.setItem(
      "fs.consent.v1",
      JSON.stringify({
        purposes: { essential: true, analytics: true },
        policyVersion: "2026-12-22",
        receiptId: "cr_old",
        decidedAt: new Date().toISOString(),
        withdrawnAt: null,
      }),
    );
    render(<ConsentBanner />);
    window.dispatchEvent(new CustomEvent("foodshare:consent-settings"));
    await waitFor(() => expect(screen.getByText("Withdraw consent")).toBeTruthy());
    fireEvent.click(screen.getByText("Withdraw consent"));
    await waitFor(() => expect(fetchCalls.some((c) => c.url.includes("/withdraw"))).toBe(true));
    // withdrawal flips the local gate: analytics off
    const { hasAnalyticsConsent } = await import("@/lib/consent/consent");
    expect(hasAnalyticsConsent()).toBe(false);
  });
});
