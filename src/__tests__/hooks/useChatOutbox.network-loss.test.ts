/**
 * Network-loss scenario for the chat outbox (t_9fa2d559 acceptance):
 *
 *   offline → messages queue persistently → connectivity returns → each
 *   message is delivered exactly once, in order; concurrent flush triggers
 *   (online event + manual retry) never double-send; failed attempts retry
 *   with the SAME clientId; permanent rejections drop.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useChatOutbox, type DeliverOutcome } from "@/hooks/useChatOutbox";
import { clearOutbox, listOutbox, type QueuedChatMessage } from "@/lib/chat/offlineOutbox";
import { mockOnlineStatus } from "@/lib/testing/test-utils";

const ROOM = "33333333-3333-4333-8333-333333333333";

type DeliverCall = { clientId: string; text: string };

function makeDeliver(outcomes: DeliverOutcome[] | ((m: QueuedChatMessage) => DeliverOutcome)) {
  const calls: DeliverCall[] = [];
  let i = 0;
  const deliver = async (m: QueuedChatMessage): Promise<DeliverOutcome> => {
    calls.push({ clientId: m.clientId, text: m.text });
    const outcome = typeof outcomes === "function" ? outcomes(m) : (outcomes[i++] ?? "sent");
    // Small async gap so concurrent-flush races are real.
    await new Promise((r) => setTimeout(r, 5));
    return outcome;
  };
  return { calls, deliver };
}

function setup(outcomes: DeliverOutcome[] | ((m: QueuedChatMessage) => DeliverOutcome)) {
  const { calls, deliver } = makeDeliver(outcomes);
  const hook = renderHook(() => useChatOutbox({ roomId: ROOM, deliver, backoffBaseMs: 1, jitter: false }));
  return { ...hook, calls, deliver };
}

function queue(
  hook: {
    result: {
      current: { enqueue: (m: Omit<QueuedChatMessage, "attempts">) => void };
    };
  },
  text: string,
) {
  act(() => {
    hook.result.current.enqueue({
      clientId: `client-${text}`,
      roomId: ROOM,
      text,
      image: null,
      createdAt: Date.now(),
    });
  });
}

let online: ReturnType<typeof mockOnlineStatus>;

beforeEach(() => {
  clearOutbox();
  online = mockOnlineStatus(true);
});

afterEach(() => {
  clearOutbox();
  online.setOnline();
});

describe("useChatOutbox — network-loss scenario", () => {
  it("queues while offline and delivers each message exactly once when back online", async () => {
    online.setOffline();
    const { result, calls, unmount } = setup([]);

    queue({ result }, "one");
    queue({ result }, "two");
    queue({ result }, "three");

    // Offline: nothing delivered, everything persisted for this room.
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(0);
    expect(listOutbox(ROOM).map((m) => m.text)).toEqual(["one", "two", "three"]);
    expect(result.current.pending.map((m) => m.text)).toEqual(["one", "two", "three"]);

    // Connectivity returns: the online event drains the queue in order.
    online.setOnline();
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls.map((c) => c.text)).toEqual(["one", "two", "three"]);
    expect(listOutbox(ROOM)).toHaveLength(0);
    await waitFor(() => expect(result.current.pending).toHaveLength(0));

    // A second online event (or any extra flush trigger) must not re-send.
    online.setOnline();
    act(() => result.current.flushNow());
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(3);
    unmount();
  });

  it("survives a page reload: the queue persisted offline is drained on mount", async () => {
    online.setOffline();
    const first = setup([]);
    queue({ result: first.result }, "persisted");
    expect(listOutbox(ROOM)).toHaveLength(1);
    first.unmount();

    online.setOnline();
    const second = setup([]);
    // Wait for the drain to fully settle (deliver call + removal), then assert.
    await waitFor(() => expect(listOutbox(ROOM)).toHaveLength(0));
    expect(second.calls).toHaveLength(1);
    expect(second.calls[0]!.text).toBe("persisted");
    second.unmount();
  });

  it("single-flight: concurrent flush triggers never double-send an entry", async () => {
    const { result, calls, unmount } = setup(["sent", "sent"]);
    queue({ result }, "a");
    queue({ result }, "b");

    // Hammer the flush path while the first pass is mid-delivery.
    act(() => result.current.flushNow());
    act(() => result.current.flushNow());
    online.setOnline();
    act(() => result.current.flushNow());

    await waitFor(() => expect(listOutbox(ROOM)).toHaveLength(0));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(2);
    expect(new Set(calls.map((c) => c.clientId)).size).toBe(2);
    unmount();
  });

  it("retries a failed attempt with the SAME clientId, then removes it", async () => {
    const { result, calls, unmount } = setup(["retry", "sent"]);
    queue({ result }, "flaky");

    await waitFor(() => expect(calls).toHaveLength(1));
    // First attempt failed with "retry": entry stays, attempt counter bumped.
    await waitFor(() => expect(listOutbox(ROOM)[0]?.attempts).toBe(1));
    expect(listOutbox(ROOM)[0]!.clientId).toBe("client-flaky");

    // Manual retry re-delivers the same clientId and clears the entry.
    act(() => result.current.flushNow());
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.clientId).toBe("client-flaky");
    await waitFor(() => expect(listOutbox(ROOM)).toHaveLength(0));
    unmount();
  });

  it("drops permanent rejections instead of retrying forever", async () => {
    const { result, calls, unmount } = setup(["drop"]);
    queue({ result }, "forbidden");

    await waitFor(() => expect(listOutbox(ROOM)).toHaveLength(0));
    await new Promise((r) => setTimeout(r, 10));
    expect(calls).toHaveLength(1);
    unmount();
  });

  it("treats a thrown delivery as retryable and keeps the entry", async () => {
    let callCount = 0;
    const throwOnce = async (_m: QueuedChatMessage): Promise<DeliverOutcome> => {
      callCount++;
      throw new Error("transport down");
    };
    const hook = renderHook(() =>
      useChatOutbox({
        roomId: ROOM,
        deliver: throwOnce,
        backoffBaseMs: 1,
        jitter: false,
      }),
    );
    act(() => {
      hook.result.current.enqueue({
        clientId: "client-throw",
        roomId: ROOM,
        text: "boom",
        image: null,
        createdAt: Date.now(),
      });
    });

    await waitFor(() => expect(listOutbox(ROOM)[0]?.attempts).toBe(1));
    expect(listOutbox(ROOM)[0]!.clientId).toBe("client-throw");
    expect(callCount).toBe(1);
    hook.unmount();
  });
});
