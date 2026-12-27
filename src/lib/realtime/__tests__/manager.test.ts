/**
 * Unit tests for realtime/manager.ts — subscribe/unsubscribe lifecycle,
 * reconnection backoff, and channel teardown.
 *
 * The Supabase client is mocked at the module boundary so channel creation,
 * status callbacks, payload delivery, and removeChannel teardown are all
 * observable. Reconnection backoff is asserted by capturing the delay
 * arguments handed to setTimeout (exponential doubling, capped), and the
 * fail-closed path (max attempts -> "error" status) is exercised end to end.
 *
 * Note: unsubscribe is exercised with both explicit and auto-generated
 * subscription ids. The auto-id leak (subscribe() stored the raw config, so
 * a generated id never matched the stored sub) is fixed by stamping the id
 * onto the stored config; the regression test below pins the teardown.
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";

type ChannelStatus = "SUBSCRIBED" | "CHANNEL_ERROR" | "TIMED_OUT" | "CLOSED";

let nextStatus: ChannelStatus | null = "SUBSCRIBED";
let createdChannels: MockChannel[] = [];
let removedChannels: MockChannel[] = [];

class MockChannel {
  name = "";
  onConfig: { event?: string; schema?: string; table?: string; filter?: string } | null = null;
  private payloadCb: ((payload: unknown) => void) | null = null;
  private statusCb: ((status: ChannelStatus) => void) | null = null;

  on = mock(
    (
      _type: string,
      config: { event?: string; schema?: string; table?: string; filter?: string },
      cb: (payload: unknown) => void,
    ) => {
      this.onConfig = config;
      this.payloadCb = cb;
      return this;
    },
  );

  subscribe = mock((cb: (status: ChannelStatus) => void) => {
    this.statusCb = cb;
    if (nextStatus) cb(nextStatus);
    return this;
  });

  emit(status: ChannelStatus): void {
    this.statusCb?.(status);
  }

  fire(payload: unknown): void {
    this.payloadCb?.(payload);
  }
}

const mockSupabaseClient = {
  channel: mock((name: string) => {
    const ch = new MockChannel();
    ch.name = name;
    createdChannels.push(ch);
    return ch;
  }),
  removeChannel: mock((ch: MockChannel) => {
    removedChannels.push(ch);
  }),
};

mock.module("@/lib/supabase/client", () => ({
  supabase: mockSupabaseClient,
}));

import { getRealtimeManager, getRealtimeMetrics, RealtimeManager, subscribeToChanges } from "../manager";

const restorers: Array<() => void> = [];

const spyConsole = (method: "log" | "error") => {
  const spy = spyOn(console, method);
  spy.mockImplementation(() => {});
  restorers.push(() => spy.mockRestore());
  return spy;
};

const samplePayload = (eventType: string) => ({
  eventType,
  new: { id: 1 },
  old: {},
  commit_timestamp: new Date().toISOString(),
  schema: "public",
  table: "products",
});

beforeEach(() => {
  RealtimeManager.resetInstance();
  createdChannels = [];
  removedChannels = [];
  nextStatus = "SUBSCRIBED";
});

afterEach(() => {
  RealtimeManager.resetInstance();
  while (restorers.length) restorers.pop()?.();
});

describe("RealtimeManager", () => {
  describe("singleton lifecycle", () => {
    it("returns a singleton instance and resetInstance creates a fresh one", () => {
      const a = RealtimeManager.getInstance();
      const b = RealtimeManager.getInstance();
      expect(a).toBe(b);

      RealtimeManager.resetInstance();
      const c = RealtimeManager.getInstance();
      expect(c).not.toBe(a);
    });
  });

  describe("subscribe/unsubscribe lifecycle", () => {
    it("registers a subscription and tears the channel down on unsubscribe", () => {
      const manager = RealtimeManager.getInstance({ enableBatching: false });
      const handle = manager.subscribe({ id: "sub-1", table: "products", event: "INSERT", onData: () => {} });

      expect(handle.id).toBe("sub-1");
      expect(handle.channel).toBe("public:products");
      expect(handle.table).toBe("products");
      expect(manager.getStatus()).toBe("connected");
      expect(manager.getMetrics().subscriptionCount).toBe(1);
      expect(createdChannels).toHaveLength(1);

      handle.unsubscribe();
      expect(manager.getMetrics().subscriptionCount).toBe(0);
      expect(removedChannels).toHaveLength(1);
      expect(removedChannels[0]).toBe(createdChannels[0]);
    });

    it("generates a subscription id when the config omits one", () => {
      const manager = RealtimeManager.getInstance();
      const handle = manager.subscribe({ table: "products", event: "INSERT", onData: () => {} });
      expect(typeof handle.id).toBe("string");
      expect(handle.id.length).toBeGreaterThan(0);
    });

    it("removes an auto-id subscription on unsubscribe (regression: id stamped on stored config)", () => {
      const manager = RealtimeManager.getInstance({ enableBatching: false });
      const handle = manager.subscribe({ table: "products", event: "INSERT", onData: () => {} });
      expect(typeof handle.id).toBe("string");
      expect(manager.getMetrics().subscriptionCount).toBe(1);
      expect(createdChannels).toHaveLength(1);

      handle.unsubscribe();
      expect(manager.getMetrics().subscriptionCount).toBe(0);
      expect(removedChannels).toHaveLength(1);
      expect(removedChannels[0]).toBe(createdChannels[0]);
    });

    it("derives channel names from schema, table and filter", () => {
      const manager = RealtimeManager.getInstance();
      const h1 = manager.subscribe({ id: "a", table: "messages", schema: "chat", event: "*", onData: () => {} });
      expect(h1.channel).toBe("chat:messages");

      const h2 = manager.subscribe({
        id: "b",
        table: "messages",
        event: "*",
        filter: "room_id=eq.5",
        onData: () => {},
      });
      expect(h2.channel).toBe("public:messages:room_id=eq.5");
    });

    it("shares one channel across subscriptions and only tears down at zero", () => {
      const manager = RealtimeManager.getInstance();
      const h1 = manager.subscribe({ id: "a", table: "products", event: "INSERT", onData: () => {} });
      const h2 = manager.subscribe({ id: "b", table: "products", event: "INSERT", onData: () => {} });

      expect(h1.channel).toBe(h2.channel);
      expect(createdChannels).toHaveLength(1);
      expect(manager.getMetrics().subscriptionCount).toBe(2);

      h1.unsubscribe();
      expect(manager.getMetrics().subscriptionCount).toBe(1);
      expect(removedChannels).toHaveLength(0); // channel kept while subscriptions remain

      h2.unsubscribe();
      expect(manager.getMetrics().subscriptionCount).toBe(0);
      expect(removedChannels).toHaveLength(1);
    });

    it("disconnect removes every channel and clears subscriptions", () => {
      const manager = RealtimeManager.getInstance();
      manager.subscribe({ id: "a", table: "products", event: "INSERT", onData: () => {} });
      manager.subscribe({ id: "b", table: "orders", event: "UPDATE", onData: () => {} });
      expect(createdChannels).toHaveLength(2);

      manager.disconnect();
      expect(removedChannels).toHaveLength(2);
      expect(manager.getMetrics().subscriptionCount).toBe(0);
      expect(manager.getStatus()).toBe("disconnected");
    });
  });

  describe("reconnection backoff", () => {
    it("reconnects with exponential backoff and fails closed at max attempts", async () => {
      const statuses: string[] = [];
      const errorSpy = spyConsole("error");
      spyConsole("log");
      nextStatus = "CHANNEL_ERROR";

      const manager = RealtimeManager.getInstance({
        initialReconnectDelayMs: 10,
        maxReconnectDelayMs: 1000,
        maxReconnectAttempts: 3,
        heartbeatIntervalMs: 100000,
        onStatusChange: (s) => statuses.push(s),
      });

      const realSetTimeout = globalThis.setTimeout;
      const delays: number[] = [];
      const spySetTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
        delays.push(ms ?? 0);
        return realSetTimeout(fn, ms as number, ...args);
      }) as typeof globalThis.setTimeout;
      (globalThis as { setTimeout: typeof globalThis.setTimeout }).setTimeout = spySetTimeout;

      try {
        manager.subscribe({ id: "sub", table: "products", event: "INSERT", onData: () => {} });
        // error 1 -> 10ms, reconnect -> error 2 -> 20ms, reconnect -> error 3 -> 40ms,
        // reconnect -> error 4 hits maxReconnectAttempts -> status "error", chain stops.
        await new Promise((resolve) => realSetTimeout(resolve, 400));
      } finally {
        (globalThis as { setTimeout: typeof globalThis.setTimeout }).setTimeout = realSetTimeout;
      }

      expect(delays).toEqual([10, 20, 40]);
      expect(manager.getStatus()).toBe("error");
      expect(manager.getMetrics().reconnectCount).toBe(3);
      expect(errorSpy).toHaveBeenCalled();
      expect(statuses).toContain("reconnecting");
      expect(statuses).toContain("error");
      expect(createdChannels).toHaveLength(4); // initial + 3 reconnects
      expect(removedChannels).toHaveLength(3); // each reconnect removed the old channel
    });

    it("marks disconnected on CLOSED status", () => {
      const manager = RealtimeManager.getInstance({ heartbeatIntervalMs: 100000 });
      manager.subscribe({ id: "sub", table: "products", event: "INSERT", onData: () => {} });
      expect(manager.getStatus()).toBe("connected");

      createdChannels[0]?.emit("CLOSED");
      expect(manager.getStatus()).toBe("disconnected");
    });
  });

  describe("payload delivery", () => {
    it("batches payloads within the batch window and delivers each once", async () => {
      const received: unknown[] = [];
      const manager = RealtimeManager.getInstance({
        enableBatching: true,
        batchWindowMs: 10,
        heartbeatIntervalMs: 100000,
      });
      manager.subscribe({ id: "sub", table: "products", event: "INSERT", onData: (p) => received.push(p) });

      createdChannels[0]?.fire(samplePayload("INSERT"));
      createdChannels[0]?.fire(samplePayload("UPDATE"));
      expect(received).toHaveLength(0); // still inside the batch window

      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(received).toHaveLength(2);
      expect(manager.getMetrics().totalMessages).toBe(2);
    });

    it("delivers immediately without batching and isolates subscriber errors", () => {
      const errorSpy = spyConsole("error");
      const received: unknown[] = [];
      const manager = RealtimeManager.getInstance({ enableBatching: false, heartbeatIntervalMs: 100000 });

      manager.subscribe({
        id: "bad",
        table: "products",
        event: "INSERT",
        onData: () => {
          throw new Error("subscriber boom");
        },
        onError: (e) => received.push(e),
      });
      manager.subscribe({ id: "good", table: "products", event: "INSERT", onData: (p) => received.push(p) });

      createdChannels[0]?.fire(samplePayload("INSERT"));

      expect(received).toHaveLength(2); // Error routed to onError + payload to the healthy sub
      expect(received[0]).toBeInstanceOf(Error);
      expect((received[0] as Error).message).toBe("subscriber boom");
      expect(errorSpy).toHaveBeenCalled();
    });
  });

  describe("convenience functions", () => {
    it("exposes subscribeToChanges and getRealtimeMetrics helpers", () => {
      const handle = subscribeToChanges({ table: "notifications", event: "UPDATE", onData: () => {} });
      expect(handle).toBeDefined();
      expect(getRealtimeMetrics()).toBeDefined();
      expect(getRealtimeMetrics().subscriptionCount).toBe(1);
      expect(getRealtimeManager()).toBeInstanceOf(RealtimeManager);
    });
  });
});
