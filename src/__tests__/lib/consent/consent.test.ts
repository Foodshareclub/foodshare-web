import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// The consent lib reads localStorage/document/window at call time; happy-dom
// (preloaded via bunfig) provides them. Reset storage between tests.
beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  mock.restore();
  window.localStorage.clear();
});

describe("consent lib", () => {
  test("getVisitorId is stable and persisted", async () => {
    const { getVisitorId } = await import("@/lib/consent/consent");
    const first = getVisitorId();
    expect(first.length).toBeGreaterThanOrEqual(8);
    expect(getVisitorId()).toBe(first);
    expect(window.localStorage.getItem("fs.consent.visitor")).toBe(first);
  });

  test("hasAnalyticsConsent false without a decision", async () => {
    const { hasAnalyticsConsent } = await import("@/lib/consent/consent");
    expect(hasAnalyticsConsent()).toBe(false);
  });

  test("hasAnalyticsConsent true only when analytics granted and not withdrawn", async () => {
    const { getConsentState, hasAnalyticsConsent } = await import("@/lib/consent/consent");
    // Grant analytics
    window.localStorage.setItem(
      "fs.consent.v1",
      JSON.stringify({
        purposes: { essential: true, analytics: true, marketing: false },
        policyVersion: "2026-12-22",
        receiptId: "cr_test",
        decidedAt: new Date().toISOString(),
        withdrawnAt: null,
      }),
    );
    expect(hasAnalyticsConsent()).toBe(true);
    expect(getConsentState()?.receiptId).toBe("cr_test");

    // Withdrawal flips the gate even though the purposes map still says true
    window.localStorage.setItem(
      "fs.consent.v1",
      JSON.stringify({
        purposes: { essential: true, analytics: true, marketing: false },
        policyVersion: "2026-12-22",
        receiptId: "cr_test",
        decidedAt: new Date().toISOString(),
        withdrawnAt: new Date().toISOString(),
      }),
    );
    expect(hasAnalyticsConsent()).toBe(false);
  });

  test("recordConsent posts the ledger shape and mirrors the receipt locally", async () => {
    const fetchMock = mock(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.source).toBe("web");
      expect(body.purposes.analytics).toBe(true);
      expect(typeof body.visitorId).toBe("string");
      return new Response(JSON.stringify({ success: true, data: { receiptId: "cr_abc123", recorded: true } }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const { recordConsent, getConsentState, hasAnalyticsConsent } = await import("@/lib/consent/consent");
    const receiptId = await recordConsent({ essential: true, analytics: true, marketing: true });
    expect(receiptId).toBe("cr_abc123");
    expect(getConsentState()?.receiptId).toBe("cr_abc123");
    expect(hasAnalyticsConsent()).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/functions/v1/api-v1-consent/record");
  });

  test("recordConsent keeps the local decision when the ledger write fails", async () => {
    globalThis.fetch = (async () => new Response("error", { status: 500 })) as unknown as typeof fetch;
    const { recordConsent, getConsentState } = await import("@/lib/consent/consent");
    const receiptId = await recordConsent({ essential: true, analytics: false, marketing: false });
    expect(receiptId).toBeNull();
    // Local mirror still records the decision so the banner does not re-ask
    expect(getConsentState()).not.toBeNull();
    expect(getConsentState()?.receiptId).toBeNull();
  });

  test("withdrawConsent stamps the server, clears GA cookies, and flips the gate", async () => {
    const calls: string[] = [];
    globalThis.fetch = (async (url: string, init?: RequestInit) => {
      calls.push(String(url));
      const body = JSON.parse(String(init?.body));
      expect(typeof body.visitorId).toBe("string");
      return new Response(JSON.stringify({ success: true, data: { withdrawn: true, receiptId: "cr_abc123" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    // happy-dom runs on about:blank where document.cookie writes are no-ops;
    // stub a jar with browser semantics (expired-set deletes the cookie).
    let jar = "_ga=GA1.2.123; _gid=tt; session=keep";
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get() {
        return jar;
      },
      set(value: string) {
        const [pair] = value.split(";");
        const name = pair.split("=")[0]?.trim();
        const val = pair.split("=").slice(1).join("=");
        const existing = jar ? jar.split("; ").filter(Boolean) : [];
        const kept = existing.filter((c) => c.split("=")[0]?.trim() !== name);
        if (val) kept.push(`${name}=${val}`);
        jar = kept.join("; ");
      },
    });

    // Seed an active decision + GA cookies
    window.localStorage.setItem(
      "fs.consent.v1",
      JSON.stringify({
        purposes: { essential: true, analytics: true },
        policyVersion: "2026-12-22",
        receiptId: "cr_abc123",
        decidedAt: new Date().toISOString(),
        withdrawnAt: null,
      }),
    );

    const { withdrawConsent, hasAnalyticsConsent, getConsentState } = await import("@/lib/consent/consent");
    await withdrawConsent();

    expect(calls.some((c) => c.includes("/withdraw"))).toBe(true);
    expect(hasAnalyticsConsent()).toBe(false);
    expect(getConsentState()?.withdrawnAt).not.toBeNull();
    // GA cookies gone, unrelated cookie kept
    expect(document.cookie).not.toContain("_ga=");
    expect(document.cookie).not.toContain("_gid=");
    expect(document.cookie).toContain("session=keep");
  });

  test("consent change event fires on state save", async () => {
    const { recordConsent, CONSENT_CHANGE_EVENT } = await import("@/lib/consent/consent");
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ success: true, data: { receiptId: "cr_x" } }), {
        status: 201,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    let fired = 0;
    window.addEventListener(CONSENT_CHANGE_EVENT, () => fired++);
    await recordConsent({ essential: true, analytics: true });
    expect(fired).toBe(1);
  });
});
