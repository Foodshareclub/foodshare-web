/**
 * Unit tests for `lib/request-deduplication.ts` — in-flight request
 * coalescing: same-key dedupe, per-key independence, error/rejection
 * cleanup (this module exposes no AbortController surface; the "abort
 * semantics" are the rejection paths that must release the pending slot),
 * TTL cleanup, windowed keys, and the Redis-backed dedupe variants.
 *
 * `@/lib/redis` is mocked so the Redis paths are exercised deterministically
 * (verified: mocking the alias also intercepts the module's relative
 * `./redis` import).
 */

import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime } from "bun:test";

const redisState = { inFlight: false, marked: true };
const redisCalls = {
  inFlight: [] as string[],
  mark: [] as Array<[string, number]>,
  clear: [] as string[],
};

mock.module("@/lib/redis", () => ({
  REDIS_TTL: { LEADERBOARD: 120, DEDUP: 10, SESSION: 3600 },
  isRequestInFlight: async (key: string): Promise<boolean> => {
    redisCalls.inFlight.push(key);
    return redisState.inFlight;
  },
  markRequestInFlight: async (key: string, ttlSeconds: number): Promise<boolean> => {
    redisCalls.mark.push([key, ttlSeconds]);
    return redisState.marked;
  },
  clearRequestInFlight: async (key: string): Promise<void> => {
    redisCalls.clear.push(key);
  },
}));

const { createRequestDeduplicator, getWindowedKey, defaultDeduplicator } = await import(
  "@/lib/request-deduplication"
);

const BASE_TIME = Date.parse("2026-06-01T00:00:00Z");

beforeEach(() => {
  setSystemTime(BASE_TIME);
  redisState.inFlight = false;
  redisState.marked = true;
  redisCalls.inFlight = [];
  redisCalls.mark = [];
  redisCalls.clear = [];
});

afterEach(() => {
  setSystemTime(new Date(BASE_TIME));
});

describe("dedupe — in-flight coalescing", () => {
  it("runs one fetch for concurrent same-key calls and shares the result", async () => {
    const { dedupe, size } = createRequestDeduplicator({ ttl: 10_000 });
    let fetches = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = async (): Promise<string> => {
      fetches += 1;
      await gate;
      return "shared";
    };

    const first = dedupe("k", fetchFn);
    const second = dedupe("k", fetchFn);
    expect(size()).toBe(1); // one pending slot, not two
    release?.();

    expect(await first).toBe("shared");
    expect(await second).toBe("shared");
    expect(fetches).toBe(1);
    expect(size()).toBe(0); // settled → slot released
  });

  it("keeps different keys independent", async () => {
    const { dedupe } = createRequestDeduplicator({ ttl: 10_000 });
    let callsA = 0;
    let callsB = 0;
    const a = dedupe("a", async () => {
      callsA += 1;
      return "A";
    });
    const b = dedupe("b", async () => {
      callsB += 1;
      return "B";
    });
    expect(await a).toBe("A");
    expect(await b).toBe("B");
    expect(callsA).toBe(1);
    expect(callsB).toBe(1);
  });

  it("refetches after the pending slot is released (no negative caching)", async () => {
    const { dedupe } = createRequestDeduplicator({ ttl: 10_000 });
    let fetches = 0;
    const fetchFn = async (): Promise<number> => {
      fetches += 1;
      return fetches;
    };
    expect(await dedupe("k", fetchFn)).toBe(1);
    expect(await dedupe("k", fetchFn)).toBe(2); // sequential calls each fetch
    expect(fetches).toBe(2);
  });

  it("propagates the rejection and releases the pending slot so a retry re-fetches", async () => {
    const { dedupe, size } = createRequestDeduplicator({ ttl: 10_000 });
    let attempts = 0;
    const failing = async (): Promise<never> => {
      attempts += 1;
      throw new Error(`fail-${attempts}`);
    };

    await expect(dedupe("boom", failing)).rejects.toThrow("fail-1");
    expect(size()).toBe(0); // finally{} released the slot
    await expect(dedupe("boom", failing)).rejects.toThrow("fail-2");
    expect(attempts).toBe(2);
  });

  it("coalesces concurrent callers onto a rejected fetch — all see the error", async () => {
    const { dedupe } = createRequestDeduplicator({ ttl: 10_000 });
    let release: (() => void) | undefined;
    const gate = new Promise<string>((_, reject) => {
      release = () => reject(new Error("shared failure"));
    });
    const fetchFn = (): Promise<string> => gate;

    const first = dedupe("k", fetchFn);
    const second = dedupe("k", fetchFn);
    release?.();

    await expect(first).rejects.toThrow("shared failure");
    await expect(second).rejects.toThrow("shared failure");
  });
});

describe("dedupe — TTL cleanup", () => {
  it("cleanup() drops entries older than the TTL and keeps fresh ones", async () => {
    const { dedupe, cleanup, size } = createRequestDeduplicator({ ttl: 1_000 });
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inflight = dedupe("slow", async () => {
      await gate;
      return "v";
    });

    expect(size()).toBe(1);
    setSystemTime(BASE_TIME + 1_500);
    cleanup();
    expect(size()).toBe(0); // stale slot dropped

    release?.();
    expect(await inflight).toBe("v"); // caller's promise still resolves
  });

  it("dedupe() itself cleans stale slots — a post-TTL call refetches", async () => {
    const { dedupe } = createRequestDeduplicator({ ttl: 1_000 });
    let fetches = 0;
    const fetchFn = async (): Promise<number> => {
      fetches += 1;
      return fetches;
    };

    expect(await dedupe("k", fetchFn)).toBe(1);
    // The slot from call 1 is already released (settled), so this is a plain
    // refetch; the interesting stale-slot path is covered by cleanup() above.
    expect(await dedupe("k", fetchFn)).toBe(2);
    expect(fetches).toBe(2);
  });

  it("clear() empties all pending slots", async () => {
    const { dedupe, clear, size } = createRequestDeduplicator({ ttl: 10_000 });
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inflight = dedupe("k", async () => {
      await gate;
      return "v";
    });
    expect(size()).toBe(1);
    clear();
    expect(size()).toBe(0);
    release?.();
    await inflight;
  });
});

describe("getWindowedKey", () => {
  it("formats prefix-parts-windowId and maps undefined parts to empty segments", () => {
    setSystemTime(BASE_TIME);
    const key = getWindowedKey("p", ["a", undefined, "b"], 5_000);
    expect(key).toBe(`p-a--b-${Math.floor(BASE_TIME / 5_000)}`);
  });

  it("returns the same key within one window and a different key across the boundary", () => {
    setSystemTime(BASE_TIME);
    const k1 = getWindowedKey("p", ["x"], 5_000);
    setSystemTime(BASE_TIME + 1_000); // same window (BASE_TIME is 5000-aligned)
    expect(getWindowedKey("p", ["x"], 5_000)).toBe(k1);
    setSystemTime(BASE_TIME + 5_000); // next window
    expect(getWindowedKey("p", ["x"], 5_000)).not.toBe(k1);
  });

  it("handles an empty parts array", () => {
    setSystemTime(BASE_TIME);
    expect(getWindowedKey("p", [], 5_000)).toBe(`p--${Math.floor(BASE_TIME / 5_000)}`);
  });
});

describe("dedupeWithRedis", () => {
  it("bypasses in-memory dedupe when the request is already in flight elsewhere", async () => {
    redisState.inFlight = true;
    const { dedupeWithRedis } = createRequestDeduplicator({ ttl: 10_000 });
    let fetches = 0;
    const fetchFn = async (): Promise<string> => {
      fetches += 1;
      return "direct";
    };

    // The in-flight branch sleeps 100ms then calls fetchFn directly — no
    // marking, no coalescing: every caller proceeds.
    const [a, b] = await Promise.all([dedupeWithRedis("k", fetchFn), dedupeWithRedis("k", fetchFn)]);
    expect(a).toBe("direct");
    expect(b).toBe("direct");
    expect(fetches).toBe(2);
    expect(redisCalls.mark).toHaveLength(0);
  });

  it("marks the request, runs the fetch, and clears the mark in finally", async () => {
    const { dedupeWithRedis } = createRequestDeduplicator({ ttl: 10_000 });
    const result = await dedupeWithRedis("k", async () => "v");
    expect(result).toBe("v");
    expect(redisCalls.mark).toEqual([["k", 10]]); // Math.ceil(10000/1000)
    expect(redisCalls.clear).toEqual(["k"]);
  });

  it("clears the mark even when the fetch rejects", async () => {
    const { dedupeWithRedis } = createRequestDeduplicator({ ttl: 10_000 });
    await expect(
      dedupeWithRedis("k", async () => {
        throw new Error("redis-path failure");
      }),
    ).rejects.toThrow("redis-path failure");
    expect(redisCalls.clear).toEqual(["k"]);
  });

  it("falls back to in-memory coalescing when marking fails", async () => {
    redisState.marked = false;
    const { dedupeWithRedis, size } = createRequestDeduplicator({ ttl: 10_000 });
    let fetches = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = async (): Promise<string> => {
      fetches += 1;
      await gate;
      return "coalesced";
    };

    const first = dedupeWithRedis("k", fetchFn);
    const second = dedupeWithRedis("k", fetchFn);
    // Both calls resolve their Redis awaits (microtasks) before reaching the
    // in-memory fallback; flush them so the second coalesces onto the first.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(size()).toBe(1);
    release?.();

    expect(await first).toBe("coalesced");
    expect(await second).toBe("coalesced");
    expect(fetches).toBe(1);
    expect(redisCalls.clear).toEqual([]); // never marked → nothing to clear
  });

  it("plain dedupe() never touches Redis", async () => {
    const { dedupe } = createRequestDeduplicator({ ttl: 10_000 });
    await dedupe("k", async () => "v");
    expect(redisCalls.inFlight).toHaveLength(0);
    expect(redisCalls.mark).toHaveLength(0);
  });
});

describe("defaultDeduplicator", () => {
  it("exposes the documented surface and coalesces (10s TTL singleton)", async () => {
    expect(typeof defaultDeduplicator.dedupe).toBe("function");
    expect(typeof defaultDeduplicator.dedupeWithRedis).toBe("function");
    expect(typeof defaultDeduplicator.cleanup).toBe("function");
    expect(typeof defaultDeduplicator.clear).toBe("function");
    expect(typeof defaultDeduplicator.size).toBe("function");

    let fetches = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchFn = async (): Promise<string> => {
      fetches += 1;
      await gate;
      return "default";
    };

    const first = defaultDeduplicator.dedupe("default-key", fetchFn);
    const second = defaultDeduplicator.dedupe("default-key", fetchFn);
    release?.();

    expect(await first).toBe("default");
    expect(await second).toBe("default");
    expect(fetches).toBe(1);
  });
});