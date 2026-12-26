/**
 * ShareButton instrumentation contract (card t_56ccb0ae).
 *
 * Pins the component-side wiring: lazy mint on first share, ?ref= on the
 * shared URL, initiated+completed event pairs under the analytics-consent
 * gate, the withdrawn-consent path emitting nothing while the share itself
 * (including the functional ref link) still works, and the platform→plan
 * channel mapping (Telegram folds into "link" — the plan enum has no
 * telegram slot).
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";

const rpcCalls: string[] = [];
const insertCalls: Array<Record<string, unknown>> = [];
let sessionUser: { id: string } | null = { id: "u1" };

mock.module("@/lib/supabase/client", () => ({
  supabase: {
    rpc: (name: string) => {
      rpcCalls.push(name);
      return Promise.resolve({ data: "REFCODE1", error: null });
    },
    auth: {
      getSession: () => Promise.resolve({ data: { session: sessionUser ? { user: sessionUser } : null } }),
    },
    from: (table: string) => ({
      insert: (row: Record<string, unknown>) => {
        if (table !== "user_events") throw new Error(`unexpected table ${table}`);
        insertCalls.push(row);
        return Promise.resolve({ error: null });
      },
    }),
  },
  createClient: () => ({}),
  isStorageHealthy: true,
}));

const { ShareButton } = await import("@/components/share/ShareButton");
const { resetShareInstrumentationCache } = await import("@/lib/analytics/share-instrumentation");

const CONSENT_KEY = "***";
const granted = { purposes: { analytics: true }, withdrawnAt: null };
const withdrawn = { purposes: { analytics: true }, withdrawnAt: "2026-12-01T00:00:00.000Z" };

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function clickClipboardMock(): ReturnType<typeof mock> {
  const writeTextMock = mock(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: writeTextMock },
    configurable: true,
    writable: true,
  });
  return writeTextMock;
}

function clickOpenMock(): ReturnType<typeof mock> {
  const openMock = mock(() => null);
  Object.defineProperty(window, "open", { value: openMock, configurable: true, writable: true });
  return openMock;
}

beforeEach(() => {
  rpcCalls.length = 0;
  insertCalls.length = 0;
  sessionUser = { id: "u1" };
  window.localStorage.clear();
  window.localStorage.setItem(CONSENT_KEY, JSON.stringify(granted));
  resetShareInstrumentationCache();
});

describe("ShareButton instrumentation", () => {
  it("copies the ref-bearing URL and emits initiated+completed under granted consent", async () => {
    const writeTextMock = clickClipboardMock();

    render(
      <ShareButton
        url="https://foodshare.club/food/1"
        title="Fresh Apples"
        defaultOpen={true}
        targetType="post"
        targetId="1"
      />,
    );

    fireEvent.click(await screen.findByText("Copy link"));
    // The copied feedback only renders after writeText settles.
    expect(await screen.findByText("Link copied!")).toBeDefined();

    // The shared URL carries the lazily minted ref.
    expect(writeTextMock).toHaveBeenCalledWith("https://foodshare.club/food/1?ref=REFCODE1");
    expect(rpcCalls).toEqual(["mint_referral_code"]);

    await flush();
    expect(insertCalls).toHaveLength(2);
    expect(insertCalls[0]).toMatchObject({
      user_id: "u1",
      event_type: "share_initiated",
      event_data: {
        target_type: "post",
        target_id: "1",
        channel_hint: "clipboard",
        variant: "default",
        ref: "REFCODE1",
      },
    });
    expect(insertCalls[1]).toMatchObject({
      user_id: "u1",
      event_type: "share_completed",
      event_data: { target_type: "post", target_id: "1", channel: "clipboard", variant: "default", ref: "REFCODE1" },
    });
  });

  it("maps platform channels to the plan enum (Telegram folds into link)", async () => {
    const openMock = clickOpenMock();

    render(
      <ShareButton
        url="https://foodshare.club/food/1"
        title="Fresh Apples"
        defaultOpen={true}
        targetType="post"
        targetId="1"
      />,
    );

    // Popup safety forbids awaiting the mint inside window.open: a cold
    // platform click shares the plain URL and starts the lazy mint for the
    // next share (pinned by the copy test + lib tests). Here the contract is
    // the channel mapping itself.
    fireEvent.click(await screen.findByText("Telegram"));

    expect(openMock).toHaveBeenCalledTimes(1);
    const telegramUrl = String(openMock.mock.calls[0]?.[0]);
    expect(telegramUrl).toContain("t.me/share/url");
    expect(rpcCalls).toEqual(["mint_referral_code"]);

    await flush();
    const completed = insertCalls.find((row) => row.event_type === "share_completed");
    expect((completed?.event_data as Record<string, unknown>).channel).toBe("link");
    expect((completed?.event_data as Record<string, unknown>).target_type).toBe("post");
    const initiated = insertCalls.find((row) => row.event_type === "share_initiated");
    expect((initiated?.event_data as Record<string, unknown>).channel_hint).toBe("link");
  });

  it("withdrawn consent emits nothing but the share still works with the ref", async () => {
    window.localStorage.setItem(CONSENT_KEY, JSON.stringify(withdrawn));
    const writeTextMock = clickClipboardMock();

    render(
      <ShareButton
        url="https://foodshare.club/food/1"
        title="Fresh Apples"
        defaultOpen={true}
        targetType="post"
        targetId="1"
      />,
    );

    fireEvent.click(await screen.findByText("Copy link"));
    expect(await screen.findByText("Link copied!")).toBeDefined();

    // The referral link is functional, not telemetry: the ref stays on the URL.
    expect(writeTextMock).toHaveBeenCalledWith("https://foodshare.club/food/1?ref=REFCODE1");
    await flush();
    expect(insertCalls).toHaveLength(0);
  });

  it("without a share target nothing is minted or emitted", async () => {
    const writeTextMock = clickClipboardMock();

    render(<ShareButton url="https://foodshare.club/food/1" title="Fresh Apples" defaultOpen={true} />);

    fireEvent.click(await screen.findByText("Copy link"));

    expect(writeTextMock).toHaveBeenCalledWith("https://foodshare.club/food/1");
    await flush();
    expect(rpcCalls).toHaveLength(0);
    expect(insertCalls).toHaveLength(0);
  });
});
