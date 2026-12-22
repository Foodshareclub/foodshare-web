/**
 * Realtime delivery + degraded-mode polling fallback (t_c5217f1f).
 *
 * Covers the chat message channel in useUnifiedChat:
 *  - postgres_changes INSERT delivery is deduped by message id and skips own messages;
 *  - a degraded channel (CHANNEL_ERROR/TIMED_OUT/CLOSED) starts a polling fallback
 *    that re-fetches the room and delivers only unseen rows from others;
 *  - recovery (SUBSCRIBED) stops the fallback.
 *
 * The server-side delivery guarantee (publication membership + participant RLS)
 * lives in foodshare-backend migration 20261217080000 and its contract test;
 * this file covers the client half.
 */

import { describe, expect, it, mock } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useUnifiedChat } from "@/hooks/useUnifiedChat";

// ---------------------------------------------------------------------------
// Fake supabase client: records channels + poll queries, resolves poll rows.
// ---------------------------------------------------------------------------

type ChannelRecorder = {
  name: string;
  handlers: Record<string, Array<(payload: unknown) => void>>;
  subscribeCb: ((status: string) => void) | null;
};

type QueryRecorder = {
  table: string;
  filters: Record<string, unknown>;
};

const channels: ChannelRecorder[] = [];
const queries: QueryRecorder[] = [];
let pollRows: Array<Record<string, unknown>> = [];
let pollCount = 0;
const delivered: Array<Record<string, unknown>> = [];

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
  return ch;
};

const fakeSupabase = {
  channel: (name: string) => makeChannel(name),
  removeChannel: () => undefined,
  from: (table: string) => {
    const q: QueryRecorder = { table, filters: {} };
    queries.push(q);
    const chain: Record<string, unknown> = {};
    chain["select"] = () => chain;
    chain["eq"] = (col: string, val: unknown) => {
      q.filters[col] = val;
      return chain;
    };
    chain["gt"] = (col: string, val: unknown) => {
      q.filters[`${col}__gt`] = val;
      return chain;
    };
    chain["order"] = () => chain;
    chain["limit"] = () => chain;
    // Presence privacy gate (fetchShowOnlineStatus): preference row read.
    // notification_preferences: null -> show_online_status missing -> visible.
    chain["single"] = () =>
      Promise.resolve({ data: { notification_preferences: null }, error: null });
    chain["then"] = (resolve: (v: { data: unknown; error: null }) => void, reject: (e: unknown) => void) => {
      pollCount++;
      return Promise.resolve({ data: pollRows, error: null }).then(resolve, reject);
    };
    return chain;
  },
};

// Stable action identities, mirroring zustand (actions are created once).
const storeActions = {
  addMessage: (m: Record<string, unknown>) => {
    delivered.push(m);
  },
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
// Helpers
// ---------------------------------------------------------------------------

const USER = "11111111-1111-4111-8111-111111111111";
const ROOM = "22222222-2222-4222-8222-222222222222";

function messageChannel(): ChannelRecorder {
  const ch = channels.find((c) => c.name === `room:${ROOM}`);
  if (!ch) throw new Error("message channel not created");
  return ch;
}

function fireInsert(ch: ChannelRecorder, row: Record<string, unknown>) {
  const handler = ch.handlers["postgres_changes"]?.[0];
  if (!handler) throw new Error("no postgres_changes handler registered");
  act(() => handler({ new: row }));
}

function fireStatus(ch: ChannelRecorder, status: string) {
  act(() => ch.subscribeCb?.(status));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function reset() {
  channels.length = 0;
  queries.length = 0;
  delivered.length = 0;
  pollRows = [];
  pollCount = 0;
}

// ---------------------------------------------------------------------------

describe("useUnifiedChat realtime delivery + fallback", () => {
  it("delivers others' INSERTs once, dedupes by id, skips own messages, no polling while connected", async () => {
    reset();
    const { result } = renderHook(() => useUnifiedChat({ userId: USER, roomId: ROOM, fallbackPollMs: 20 }));
    const ch = messageChannel();

    fireStatus(ch, "SUBSCRIBED");
    expect(result.current.isRealtimeDegraded).toBe(false);

    fireInsert(ch, { id: "m1", profile_id: "someone-else", room_id: ROOM });
    expect(delivered).toHaveLength(1);

    // Duplicate delivery (realtime + poll overlap) must not double-append.
    fireInsert(ch, { id: "m1", profile_id: "someone-else", room_id: ROOM });
    expect(delivered).toHaveLength(1);

    // Own messages are never re-delivered (optimistic append on send).
    fireInsert(ch, { id: "m2", profile_id: USER, room_id: ROOM });
    expect(delivered).toHaveLength(1);

    await sleep(80);
    expect(pollCount).toBe(0);
    expect(result.current.isRealtimeDegraded).toBe(false);
  });

  it("CHANNEL_ERROR starts the polling fallback: delivers unseen rows from others only", async () => {
    reset();
    pollRows = [
      { id: "m9", profile_id: "someone-else", room_id: ROOM },
      { id: "m10", profile_id: USER, room_id: ROOM },
    ];
    const { result } = renderHook(() => useUnifiedChat({ userId: USER, roomId: ROOM, fallbackPollMs: 20 }));
    const ch = messageChannel();

    fireStatus(ch, "CHANNEL_ERROR");
    expect(result.current.isRealtimeDegraded).toBe(true);

    await waitFor(() => expect(delivered).toHaveLength(1));
    expect(delivered[0]!["id"]).toBe("m9");

    // The poll query is scoped to the room and the timestamp window.
    // (queries[0] is the presence privacy gate's profiles read; select the
    // poll query by table.)
    const q = queries.find((x) => x.table === "room_participants")!;
    expect(q).toBeDefined();
    expect(q.table).toBe("room_participants");
    expect(q.filters["room_id"]).toBe(ROOM);
    expect(typeof q.filters["timestamp__gt"]).toBe("string");

    // Repeated polls over the same rows do not duplicate.
    const pollsBefore = pollCount;
    await sleep(80);
    expect(pollCount).toBeGreaterThan(pollsBefore);
    expect(delivered).toHaveLength(1);

    // New rows arriving during the outage are picked up.
    pollRows = [{ id: "m11", profile_id: "someone-else", room_id: ROOM }];
    await waitFor(() => expect(delivered).toHaveLength(2));
    expect(delivered[1]!["id"]).toBe("m11");
  });

  it("SUBSCRIBED after degradation stops the fallback", async () => {
    reset();
    pollRows = [{ id: "m12", profile_id: "someone-else", room_id: ROOM }];
    const { result } = renderHook(() => useUnifiedChat({ userId: USER, roomId: ROOM, fallbackPollMs: 20 }));
    const ch = messageChannel();

    fireStatus(ch, "CHANNEL_ERROR");
    await waitFor(() => expect(delivered).toHaveLength(1));

    fireStatus(ch, "SUBSCRIBED");
    expect(result.current.isRealtimeDegraded).toBe(false);

    const pollsAfterRecovery = pollCount;
    await sleep(80);
    expect(pollCount).toBe(pollsAfterRecovery);

    // Realtime still delivers after recovery.
    fireInsert(ch, { id: "m13", profile_id: "someone-else", room_id: ROOM });
    expect(delivered).toHaveLength(2);
  });
});
