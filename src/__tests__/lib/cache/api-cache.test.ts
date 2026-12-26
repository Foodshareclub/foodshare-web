/**
 * Unit tests for `lib/api-cache.ts` — the in-memory API cache: keying,
 * hit/miss accounting, TTL expiry, stale-while-revalidate (the default here,
 * unlike the multi-layer cache), concurrent-request deduplication,
 * invalidation (exact key / pattern / clear), stats, cleanup and prefetch.
 *
 * The module exports a singleton (`apiCache`) plus a module-level cleanup
 * interval; tests reset state with `apiCache.clear()` in `beforeEach` and
 * assert stats as deltas, since `clear()` does not reset the counters.
 */

import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";

const { apiCache, useAPICache } = await import("@/lib/api-cache");

const BASE_TIME = Date.parse("2026-06-01T00:00:00Z");

beforeEach(() => {
  setSystemTime(BASE_TIME);
  apiCache.clear();
});

afterEach(() => {
  setSystemTime(new Date(BASE_TIME));
});

/** Snapshot stats so assertions can use deltas (the singleton accumulates). */
function statsDelta(before: ReturnType<typeof apiCache.getStats>, after: ReturnType<typeof apiCache.getStats>) {
  return {
    hits: after.hits - before.hits,
    misses: after.misses - before.misses,
    deduped: after.deduped - before.deduped,
  };
}

describe("get — keying and hit/miss", () => {
  it("fetches on a miss, caches the result, and serves the hit without refetching", async () => {
    let fetches = 0;
    const fetcher = async (): Promise<string> => {
      fetches += 1;
      return "value";
    };

    const before = apiCache.getStats();
    expect(await apiCache.get("k1", fetcher)).toBe("value");
    const afterMiss = apiCache.getStats();
    expect(statsDelta(before, afterMiss).misses).toBe(1);

    expect(await apiCache.get("k1", fetcher)).toBe("value");
    const afterHit = apiCache.getStats();
    expect(statsDelta(before, afterHit)).toEqual({ hits: 1, misses: 1, deduped: 0 });
    expect(fetches).toBe(1);
  });

  it("keys entries independently — one key's fetch never satisfies another", async () => {
    const a = await apiCache.get("key-a", async () => "A");
    const b = await apiCache.get("key-b", async () => "B");
    expect(a).toBe("A");
    expect(b).toBe("B");
    expect(await apiCache.get("key-a", async () => "wrong")).toBe("A");
  });

  it("records a miss for an uncached key and a hit once cached", async () => {
    const before = apiCache.getStats();
    await apiCache.get("acct", async () => 1);
    await apiCache.get("acct", async () => 1);
    const after = apiCache.getStats();
    expect(statsDelta(before, after)).toEqual({ hits: 1, misses: 1, deduped: 0 });
  });
});

describe("TTL expiry", () => {
  it("refetches an entry past its TTL", async () => {
    let fetches = 0;
    const fetcher = async (): Promise<string> => {
      fetches += 1;
      return `v${fetches}`;
    };

    expect(await apiCache.get("ttl", fetcher, { ttl: 1_000, staleWhileRevalidate: false })).toBe("v1");
    setSystemTime(BASE_TIME + 1_500);
    expect(await apiCache.get("ttl", fetcher, { ttl: 1_000, staleWhileRevalidate: false })).toBe("v2");
    expect(fetches).toBe(2);
  });

  it("serves an entry exactly at the expiry boundary (expiresAt > now is fresh)", async () => {
    expect(await apiCache.get("boundary", async () => "fresh", { ttl: 1_000, staleWhileRevalidate: false })).toBe(
      "fresh",
    );
    setSystemTime(BASE_TIME + 1_000); // expiresAt === now → not > now → stale path
    // staleWhileRevalidate:false → expired entry falls through to a fresh fetch
    expect(await apiCache.get("boundary", async () => "refetched", { ttl: 1_000, staleWhileRevalidate: false })).toBe(
      "refetched",
    );
  });
});

describe("stale-while-revalidate (default ON)", () => {
  it("returns stale data immediately and refreshes the cache in the background", async () => {
    apiCache.set("swr", "stale", 10); // 10ms TTL
    setSystemTime(BASE_TIME + 50); // expired

    let fetches = 0;
    const fetcher = async (): Promise<string> => {
      fetches += 1;
      return "fresh";
    };

    const before = apiCache.getStats();
    const result = await apiCache.get("swr", fetcher); // default staleWhileRevalidate = true
    expect(result).toBe("stale");
    expect(fetches).toBe(1); // background refresh fired
    expect(statsDelta(before, apiCache.getStats()).hits).toBe(1); // served as a hit

    // Background refresh settles into the cache.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await apiCache.get("swr", fetcher)).toBe("fresh");
    expect(fetches).toBe(1); // the refreshed value is now a fresh hit
  });

  it("skips the background refresh when staleWhileRevalidate is false", async () => {
    apiCache.set("no-swr", "stale", 10);
    setSystemTime(BASE_TIME + 50);

    let fetches = 0;
    const fetcher = async (): Promise<string> => {
      fetches += 1;
      return "fresh";
    };

    expect(await apiCache.get("no-swr", fetcher, { staleWhileRevalidate: false })).toBe("fresh");
    expect(fetches).toBe(1);
  });
});

describe("concurrent-request deduplication", () => {
  it("coalesces concurrent gets for the same key into one fetch and counts the dedupe", async () => {
    let fetches = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = async (): Promise<number> => {
      fetches += 1;
      await gate;
      return 42;
    };

    const before = apiCache.getStats();
    const first = apiCache.get("coalesce", fetcher);
    const second = apiCache.get("coalesce", fetcher);
    release?.();

    expect(await first).toBe(42);
    expect(await second).toBe(42);
    expect(fetches).toBe(1);
    expect(statsDelta(before, apiCache.getStats()).deduped).toBe(1);
  });

  it("propagates the fetcher error and clears the pending slot so a retry re-fetches", async () => {
    let attempts = 0;
    const failing = async (): Promise<never> => {
      attempts += 1;
      throw new Error("api down");
    };

    await expect(apiCache.get("boom", failing, { staleWhileRevalidate: false })).rejects.toThrow("api down");
    await expect(apiCache.get("boom", failing, { staleWhileRevalidate: false })).rejects.toThrow("api down");
    expect(attempts).toBe(2);
    expect(apiCache.getStats().pending).toBe(0);
  });
});

describe("invalidation", () => {
  it("invalidate removes one key and forces a refetch", async () => {
    await apiCache.get("inv", async () => "first");
    apiCache.invalidate("inv");
    expect(await apiCache.get("inv", async () => "second")).toBe("second");
  });

  it("invalidatePattern accepts a regex", async () => {
    await apiCache.get("products:1", async () => "a");
    await apiCache.get("products:2", async () => "b");
    await apiCache.get("users:1", async () => "c");

    apiCache.invalidatePattern(/^products:/);

    expect(await apiCache.get("products:1", async () => "a2")).toBe("a2"); // refetched
    expect(await apiCache.get("users:1", async () => "wrong")).toBe("c"); // untouched
  });

  it("invalidatePattern accepts a string (converted to RegExp)", async () => {
    await apiCache.get("chat:7", async () => "x");
    apiCache.invalidatePattern("chat:");
    expect(await apiCache.get("chat:7", async () => "y")).toBe("y");
  });

  it("clear empties the cache", async () => {
    await apiCache.get("one", async () => 1);
    await apiCache.get("two", async () => 2);
    apiCache.clear();
    expect(apiCache.getStats().size).toBe(0);
    expect(await apiCache.get("one", async () => "refetched")).toBe("refetched");
  });
});

describe("cleanup", () => {
  it("removes expired entries", () => {
    apiCache.set("gone", 1, 10);
    apiCache.set("kept", 2, 10_000);
    setSystemTime(BASE_TIME + 1_000);

    apiCache.cleanup();
    const stats = apiCache.getStats();
    expect(stats.size).toBe(1);
  });

  it("removes pending requests older than 30s (stale-pending guard)", async () => {
    // pendingRequests stores {promise, timestamp}; cleanup() drops entries
    // whose timestamp is older than 30s even while the promise is unsettled.
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const inflight = apiCache.get("slow", async () => {
      await gate;
      return "done";
    });

    expect(apiCache.getStats().pending).toBe(1);
    setSystemTime(BASE_TIME + 31_000);
    apiCache.cleanup();
    expect(apiCache.getStats().pending).toBe(0);

    release?.();
    await inflight;
    expect(apiCache.getStats().pending).toBe(0); // finally{} delete is a no-op now
  });
});

describe("prefetch", () => {
  it("populates the cache and skips the fetcher when the key is already cached", async () => {
    let fetches = 0;
    const fetcher = async (): Promise<string> => {
      fetches += 1;
      return "prefetched";
    };

    await apiCache.prefetch("pf", fetcher);
    expect(await apiCache.get("pf", fetcher)).toBe("prefetched");
    await apiCache.prefetch("pf", fetcher);
    expect(fetches).toBe(1);
  });

  it("swallows fetcher errors", async () => {
    await apiCache.prefetch("pf-fail", async () => {
      throw new Error("prefetch failed");
    });
    expect(apiCache.getStats().size).toBe(0);
  });
});

describe("stats surface", () => {
  it("reports hitRate as a percentage string and the pending count", async () => {
    const before = apiCache.getStats();
    await apiCache.get("rate", async () => 1); // miss
    await apiCache.get("rate", async () => 1); // hit
    const stats = apiCache.getStats();

    expect(stats.hits).toBe(before.hits + 1);
    expect(stats.misses).toBe(before.misses + 1);
    expect(stats.hitRate).toMatch(/^\d+\.\d{2}%$/);
    expect(typeof stats.pending).toBe("number");
  });
});

describe("useAPICache", () => {
  it("exposes the singleton's methods bound to the instance", async () => {
    const { get, set, invalidate, getStats } = useAPICache();
    set("hook-key", "hook-value", 10_000);
    expect(await get("hook-key", async () => "wrong")).toBe("hook-value");
    expect(getStats().size).toBeGreaterThanOrEqual(1);
    invalidate("hook-key");
    expect(getStats().size).toBe(0);
  });
});
