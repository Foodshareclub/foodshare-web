/**
 * Persistent offline outbox storage (t_9fa2d559).
 */

import { beforeEach, describe, expect, it } from "bun:test";
import {
  bumpOutboxAttempts,
  clearOutbox,
  enqueueOutbox,
  listOutbox,
  removeOutbox,
  type QueuedChatMessage,
} from "@/lib/chat/offlineOutbox";

const ROOM = "room-1";

function msg(overrides: Partial<QueuedChatMessage> = {}): QueuedChatMessage {
  return {
    clientId: `c-${Math.random().toString(36).slice(2)}`,
    roomId: ROOM,
    text: "hello",
    image: null,
    createdAt: Date.now(),
    attempts: 0,
    ...overrides,
  };
}

beforeEach(() => {
  clearOutbox();
});

describe("offlineOutbox", () => {
  it("round-trips entries oldest-first and filters by room", () => {
    const a = msg({ text: "a" });
    const b = msg({ roomId: "room-2", text: "b" });
    const c = msg({ text: "c" });
    enqueueOutbox(a);
    enqueueOutbox(b);
    enqueueOutbox(c);

    expect(listOutbox().map((m) => m.clientId)).toEqual([a.clientId, b.clientId, c.clientId]);
    expect(listOutbox(ROOM).map((m) => m.clientId)).toEqual([a.clientId, c.clientId]);
  });

  it("dedupes by clientId — the same logical message is never queued twice", () => {
    const a = msg({ clientId: "same-id" });
    enqueueOutbox(a);
    enqueueOutbox({ ...a, text: "edited?" });
    expect(listOutbox()).toHaveLength(1);
    expect(listOutbox()[0]!.text).toBe("hello"); // first write wins
  });

  it("removes a single entry and clears everything", () => {
    const a = msg();
    const b = msg();
    enqueueOutbox(a);
    enqueueOutbox(b);
    removeOutbox(a.clientId);
    expect(listOutbox().map((m) => m.clientId)).toEqual([b.clientId]);
    clearOutbox();
    expect(listOutbox()).toHaveLength(0);
  });

  it("bumps attempt counters", () => {
    const a = msg();
    enqueueOutbox(a);
    bumpOutboxAttempts(a.clientId);
    bumpOutboxAttempts(a.clientId);
    expect(listOutbox()[0]!.attempts).toBe(2);
  });

  it("drops entries past the TTL (7 days)", () => {
    const stale = msg({ createdAt: Date.now() - 8 * 24 * 60 * 60 * 1000 });
    const fresh = msg();
    enqueueOutbox(stale);
    enqueueOutbox(fresh);
    expect(listOutbox().map((m) => m.clientId)).toEqual([fresh.clientId]);
  });

  it("caps the queue, keeping the newest entries", () => {
    for (let i = 0; i < 55; i++) {
      enqueueOutbox(msg({ text: `m${i}` }));
    }
    const items = listOutbox();
    expect(items).toHaveLength(50);
    expect(items[items.length - 1]!.text).toBe("m54");
  });

  it("survives corrupted storage", () => {
    window.localStorage.setItem("foodshare:chat-outbox:v1", "{not json");
    expect(listOutbox()).toEqual([]);
    window.localStorage.setItem("foodshare:chat-outbox:v1", JSON.stringify([{ bogus: true }, null, 42]));
    expect(listOutbox()).toEqual([]);
  });
});
