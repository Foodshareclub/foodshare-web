/**
 * Realtime connection lifecycle (t_9fa2d559): degraded channels rebuild
 * with exponential backoff, and a browser `online` event retries
 * immediately instead of waiting out the backoff slot. Covers both the
 * message channel and the presence channel — the presence rebuild is a
 * regression test: the old code removed the channel and never re-created
 * it ("re-subscribe by triggering the effect" never fires).
 */

import { describe, expect, it, mock } from "bun:test";
import { act, renderHook } from "@testing-library/react";
import { useUnifiedChat } from "@/hooks/useUnifiedChat";

// ---------------------------------------------------------------------------
// Fake supabase client (same recorder shape as the fallback test).
// ---------------------------------------------------------------------------

type ChannelRecorder = {
  name: string;
  handlers: Record<string, Array<(payload: unknown) => void>>;
  subscribeCb: ((status: string) => void) | null;
};

const channels: ChannelRecorder[] = [];

const makeChannel = (name: string) => {
  const rec: ChannelRecorder = { name, handlers: {}, subscribeCb: null };
  channels.push(rec);
  const ch: Record<string, unknown> = {};
  ch["on"] = (eventType: string, _filter: unknown, cb?: (payload: unknown) => void) => {
    if (cb) (rec.handlers[eventType] ??= []).push(cb);
    return ch;
  };
  ch["subscribe"] = (cb?: (status: string) => void) => {
    rec.subscribeCb = cb ?? null;
    return ch;
  };
  ch["presenceState"] = () => ({});
  ch["track"] = async () => undefined;
  ch["untrack"] = async () => undefined;
  ch["send"] = () => undefined;
  return ch;
};

const fakeSupabase = {
  channel: (name: string) => makeChannel(name),
  removeChannel: () => undefined,
  from: () => {
    const chain: Record<string, unknown> = {};
    chain["select"] = () => chain;
    chain["eq"] = () => chain;
    chain["gt"] = () => chain;
    chain["order"] = () => chain;
    chain["limit"] = () => chain;
    chain["then"] = (resolve: (v: { data: unknown[]; error: null }) => void) =>
      Promise.resolve({ data: [], error: null }).then(resolve);
    return chain;
  },
};

const storeActions = {
  addMessage: () => undefined,
  setNewMessage: () => undefined,
  updateRoomInList: () => undefined,
};

mock.module("@/lib/supabase/client", () => ({
  createClient: () => fakeSupabase,
}));

mock.module("@/store/zustand/useChatStore", () => ({
  useChatStore: () => storeActions,
}));

// ---------------------------------------------------------------------------

const USER = "11111111-1111-4111-8111-111111111111";
const ROOM = "22222222-2222-4222-8222-222222222222";

const byName = (name: string) => channels.filter((c) => c.name === name);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// The presence subscribe callback is async (it awaits channel.track); fire it
// inside an awaited act so no promise dangles across tests.
async function fireStatus(ch: ChannelRecorder, status: string) {
  await act(async () => {
    ch.subscribeCb?.(status);
  });
}

function reset() {
  channels.length = 0;
}

// ---------------------------------------------------------------------------

describe("useUnifiedChat reconnect lifecycle", () => {
  it("message channel: CHANNEL_ERROR rebuilds the channel with backoff and recovers on SUBSCRIBED", async () => {
    reset();
    renderHook(() =>
      useUnifiedChat({
        userId: USER,
        roomId: ROOM,
        fallbackPollMs: 50,
        reconnectBaseMs: 5,
        reconnectJitter: false,
      }),
    );

    expect(byName(`room:${ROOM}`)).toHaveLength(1);
    const first = byName(`room:${ROOM}`)[0]!;
    await fireStatus(first, "CHANNEL_ERROR");

    // Backoff slot is 5ms: a rebuilt channel appears without manual help.
    await waitForChannels(`room:${ROOM}`, 2);
    const second = byName(`room:${ROOM}`)[1]!;
    expect(second).not.toBe(first);

    // Recovery on the rebuilt channel clears degraded state and stops rebuilds.
    await fireStatus(second, "SUBSCRIBED");
    await sleep(30);
    expect(byName(`room:${ROOM}`)).toHaveLength(2);
  });

  it("message channel: `online` event retries immediately, not after the backoff slot", async () => {
    reset();
    renderHook(() =>
      useUnifiedChat({
        userId: USER,
        roomId: ROOM,
        fallbackPollMs: 50,
        reconnectBaseMs: 10_000, // slot far in the future
        reconnectJitter: false,
      }),
    );

    const first = byName(`room:${ROOM}`)[0]!;
    await fireStatus(first, "CHANNEL_ERROR"); // schedules a 10s rebuild
    await sleep(20);
    expect(byName(`room:${ROOM}`)).toHaveLength(1); // slot has NOT run

    act(() => window.dispatchEvent(new Event("online")));
    await waitForChannels(`room:${ROOM}`, 2, 200); // immediate, well under 10s
    expect(byName(`room:${ROOM}`)).toHaveLength(2);
  });

  it("message channel: a healthy channel ignores `online` events", async () => {
    reset();
    renderHook(() =>
      useUnifiedChat({
        userId: USER,
        roomId: ROOM,
        fallbackPollMs: 50,
        reconnectBaseMs: 5,
        reconnectJitter: false,
      }),
    );

    const first = byName(`room:${ROOM}`)[0]!;
    await fireStatus(first, "SUBSCRIBED");
    act(() => window.dispatchEvent(new Event("online")));
    await sleep(30);
    expect(byName(`room:${ROOM}`)).toHaveLength(1); // no churn while healthy
  });

  it("presence channel: CHANNEL_ERROR rebuilds it (old code never re-subscribed)", async () => {
    reset();
    renderHook(() =>
      useUnifiedChat({
        userId: USER,
        roomId: ROOM,
        fallbackPollMs: 50,
        reconnectBaseMs: 5,
        reconnectJitter: false,
      }),
    );

    expect(byName(`presence:${ROOM}`)).toHaveLength(1);
    const first = byName(`presence:${ROOM}`)[0]!;
    await fireStatus(first, "CHANNEL_ERROR");

    await waitForChannels(`presence:${ROOM}`, 2);
    const second = byName(`presence:${ROOM}`)[1]!;
    expect(second).not.toBe(first);

    await fireStatus(second, "SUBSCRIBED");
    await sleep(30);
    expect(byName(`presence:${ROOM}`)).toHaveLength(2);
  });

  it("presence channel: `online` event retries immediately", async () => {
    reset();
    renderHook(() =>
      useUnifiedChat({
        userId: USER,
        roomId: ROOM,
        fallbackPollMs: 50,
        reconnectBaseMs: 10_000,
        reconnectJitter: false,
      }),
    );

    const first = byName(`presence:${ROOM}`)[0]!;
    await fireStatus(first, "CHANNEL_ERROR");
    act(() => window.dispatchEvent(new Event("online")));
    await waitForChannels(`presence:${ROOM}`, 2, 200);
    expect(byName(`presence:${ROOM}`)).toHaveLength(2);
  });
});

async function waitForChannels(name: string, count: number, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (byName(name).length >= count) return;
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${count} "${name}" channels (have ${byName(name).length})`);
}
