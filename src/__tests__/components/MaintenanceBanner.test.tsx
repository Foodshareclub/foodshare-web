/**
 * MaintenanceBanner — the "clear errors" leg of the graceful degradation
 * contract (docs/04-deployment/GRACEFUL_DEGRADATION.md).
 *
 * The banner is the user-facing signal that the estate is not fully up. The
 * contract it must keep:
 *
 *   - A single health failure never shows the banner (one flap is not an
 *     outage) — it takes 3 consecutive failures in a row.
 *   - Recovery hides it again and resets the failure count.
 *   - Dismiss hides it for this outage.
 *
 * Timing is injected (initialDelayMs / initialPollIntervalMs) because the
 * polling loop is setTimeout-driven and this toolchain has no fake timers —
 * the same seam useChatOutbox uses for its backoff. The fetch mock consumes a
 * scripted answer list and then serves a per-test fallback, so a fast poll
 * loop can never drift into an unintended failure streak.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MaintenanceBanner } from "@/components/maintenance/MaintenanceBanner";

const HEALTH_URL = "/api/health";

type HealthAnswer = { ok: boolean; body?: unknown };

let answers: HealthAnswer[] = [];
let fallback: HealthAnswer = { ok: true };
let asked: string[] = [];

function healthFetch(): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    asked.push(href);
    const answer = answers.length > 0 ? (answers.shift() as HealthAnswer) : fallback;
    if (!answer.ok) {
      return new Response(JSON.stringify({ message: "database down" }), {
        status: 503,
      });
    }
    return new Response(JSON.stringify(answer.body ?? { status: "healthy", database: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  answers = [];
  fallback = { ok: true };
  asked = [];
  globalThis.fetch = healthFetch();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function renderBanner() {
  return render(<MaintenanceBanner initialDelayMs={1} initialPollIntervalMs={5} />);
}

describe("MaintenanceBanner", () => {
  it("stays hidden through one and two consecutive failures", async () => {
    answers = [{ ok: false }, { ok: false }];
    fallback = { ok: true };
    renderBanner();

    // Let several polls land; with the healthy fallback the banner must
    // never appear, however fast the loop runs.
    await waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(4), {
      timeout: 2000,
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows the banner after three consecutive failures and hides on recovery", async () => {
    answers = [{ ok: false }, { ok: false }, { ok: false }, { ok: true, body: { status: "healthy", database: true } }];
    fallback = { ok: true };
    renderBanner();

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), {
      timeout: 2000,
    });
    expect(asked.filter((u) => u === HEALTH_URL).length).toBeGreaterThanOrEqual(3);

    // Recovery: the healthy answer resets the count and hides the banner.
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull(), {
      timeout: 2000,
    });
  });

  it("shows the maintenance variant when the health route throws outright", async () => {
    globalThis.fetch = (async () => {
      throw new Error("network error");
    }) as unknown as typeof fetch;
    renderBanner();

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), {
      timeout: 2000,
    });
    // The fetch-throw path reports maintenance, distinct from a slow estate.
    // Both responsive spans render (CSS-hidden), so accept either match.
    const maintenanceCopy = screen.getAllByText(/sprucing things up|Maintenance in progress/i);
    expect(maintenanceCopy.length).toBeGreaterThan(0);
  });

  it("dismiss hides the banner", async () => {
    answers = [{ ok: false }, { ok: false }, { ok: false }];
    fallback = { ok: false };
    const user = userEvent.setup();
    renderBanner();

    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy(), {
      timeout: 2000,
    });

    await user.click(screen.getByLabelText("Common.dismiss"));
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
