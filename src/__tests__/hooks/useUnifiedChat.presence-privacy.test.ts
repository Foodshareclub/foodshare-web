/**
 * Presence privacy gate (t_447d6951).
 *
 * Acceptance clause under test: "privacy: presence opt-out respected".
 * `show_online_status` (profiles.notification_preferences) must gate every
 * presence signal the client emits:
 *  - fetchShowOnlineStatus semantics: explicit false -> hidden; missing/null
 *    -> visible (DB COALESCE default); error/throw -> hidden (fail closed);
 *  - useUnifiedChat: an opted-out user never calls channel.track() on the
 *    presence channel and never broadcasts typing, while still receiving
 *    (subscribed); a visible user tracks on SUBSCRIBED.
 */

import { beforeEach, describe, expect, it, mock } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { fetchShowOnlineStatus, useUnifiedChat } from "@/hooks/useUnifiedChat";

// ---------------------------------------------------------------------------
// fetchShowOnlineStatus unit semantics
// ---------------------------------------------------------------------------

const prefClient = (prefs: unknown, error: unknown = null) => ({
  from: (_table: string) => ({
    select: () => ({
      eq: () => ({
        single: () => Promise.resolve({ data: { notification_preferences: prefs }, error }),
      }),
    }),
  }),
});

describe("fetchShowOnlineStatus", () => {
  it("hides when show_online_status is explicitly false", async () => {
    expect(await fetchShowOnlineStatus(prefClient({ show_online_status: false }), "u1")).toBe(false);
  });

  it("shows when show_online_status is explicitly true", async () => {
    expect(await fetchShowOnlineStatus(prefClient({ show_online_status: true }), "u1")).toBe(true);
  });

  it("shows when the key is missing or prefs are null (DB default true)", async () => {
    expect(await fetchShowOnlineStatus(prefClient({ messages: true }), "u1")).toBe(true);
    expect(await fetchShowOnlineStatus(prefClient(null), "u1")).toBe(true);
  });

  it("hides (fail closed) on query error", async () => {
    expect(await fetchShowOnlineStatus(prefClient(null, { message: "boom" }), "u1")).toBe(false);
  });

  it("hides (fail closed) when the query throws", async () => {
    const throwing = {
      from: () => {
        throw new Error("network");
      },
    };
    expect(await fetchShowOnlineStatus(throwing, "u1")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Hook-level gating
// ---------------------------------------------------------------------------

type ChannelRecorder = {
  name: string;
  handlers: Record<string, Array<(payload: unknown) => void>>;
  subscribeCb: ((status: string) => void) | null;
  tracks: unknown[];
  sends: unknown[];
};

const channels: ChannelRecorder[] = [];
let prefValue: unknown = null;
let prefError: unknown = null;

const makeChannel = (name: string) => {
  const rec: ChannelRecorder = { name, handlers: {}, subscribeCb: null, tracks: [], sends: [] };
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
  ch["track"] = async (payload: unknown) => {
    rec.tracks.push(payload);
  };
  ch["untrack"] = async () => undefined;
  ch["send"] = (msg: unknown) => {
    rec.sends.push(msg);
    return Promise.resolve();
  };
  return ch;
};

const fakeSupabase = {
  channel: (name: string) => makeChannel(name),
  removeChannel: () => undefined,
  from: (_table: string) => {
    const chain: Record<string, unknown> = {};
    chain["select"] = () => chain;
    chain["eq"] = () => chain;
    chain["order"] = () => chain;
    chain["limit"] = () => chain;
    chain["single"] = () => Promise.resolve({ data: { notification_preferences: prefValue }, error: prefError });
    chain["then"] = (resolve: (v: { data: unknown; error: null }) => void) =>
      Promise.resolve({ data: [], error: null }).then(resolve);
    return chain;
  },
};

mock.module("@/lib/supabase/client", () => ({
  createClient: () => fakeSupabase,
}));

mock.module("@/store/zustand/useChatStore", () => ({
  useChatStore: () => ({
    addMessage: () => undefined,
    setNewMessage: () => undefined,
    updateRoomInList: () => undefined,
  }),
}));

const USER = "11111111-1111-4111-8111-111111111111";
const ROOM = "22222222-2222-4222-8222-222222222222";

function presenceChannel(): ChannelRecorder {
  const ch = channels.find((c) => c.name === `presence:${ROOM}`);
  if (!ch) throw new Error("presence channel not created");
  return ch;
}

// The presence channel is created only after the preference gate resolves
// (gated connect), so wait for its existence before inspecting it.
async function waitForPresenceChannel(): Promise<ChannelRecorder> {
  await waitFor(() => expect(channels.some((c) => c.name === `presence:${ROOM}`)).toBe(true));
  return presenceChannel();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(() => {
  channels.length = 0;
  prefValue = null;
  prefError = null;
});

describe("useUnifiedChat presence opt-out gating", () => {
  it("opted-out user: no track, no typing broadcast, still subscribed", async () => {
    prefValue = { show_online_status: false };
    const { result } = renderHook(() => useUnifiedChat({ userId: USER, roomId: ROOM }));
    const ch = await waitForPresenceChannel();

    // Let the preference fetch resolve, then the channel subscribes.
    await waitFor(() => expect(ch.subscribeCb).not.toBeNull());
    await act(async () => {
      await ch.subscribeCb?.("SUBSCRIBED");
    });

    expect(ch.tracks).toHaveLength(0);

    // Typing broadcast is suppressed for the opted-out user.
    act(() => result.current.sendTypingIndicator(true));
    await sleep(20);
    expect(ch.sends.filter((s) => (s as { event?: string })?.event === "typing")).toHaveLength(0);
    expect(result.current.isTyping).toBe(false);
  });

  it("visible user (key missing): tracks on SUBSCRIBED and broadcasts typing", async () => {
    prefValue = null; // show_online_status missing -> visible (DB default)
    const { result } = renderHook(() => useUnifiedChat({ userId: USER, roomId: ROOM }));
    const ch = await waitForPresenceChannel();

    await waitFor(() => expect(ch.subscribeCb).not.toBeNull());
    await act(async () => {
      await ch.subscribeCb?.("SUBSCRIBED");
    });
    expect((ch.tracks[0] as { id?: string })?.id).toBe(USER);

    await act(async () => {
      result.current.sendTypingIndicator(true);
      await Promise.resolve();
    });
    await waitFor(() => expect(ch.sends.filter((s) => (s as { event?: string })?.event === "typing")).toHaveLength(1));
    expect(result.current.isTyping).toBe(true);
  });

  it("fail closed: preference fetch error means no track", async () => {
    prefError = { message: "boom" };
    const { result } = renderHook(() => useUnifiedChat({ userId: USER, roomId: ROOM }));
    const ch = await waitForPresenceChannel();

    await waitFor(() => expect(ch.subscribeCb).not.toBeNull());
    await act(async () => {
      await ch.subscribeCb?.("SUBSCRIBED");
    });

    expect(ch.tracks).toHaveLength(0);
    act(() => result.current.sendTypingIndicator(true));
    await sleep(20);
    expect(ch.sends.filter((s) => (s as { event?: string })?.event === "typing")).toHaveLength(0);
  });
});
