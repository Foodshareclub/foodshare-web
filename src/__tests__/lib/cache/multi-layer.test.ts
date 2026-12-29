/**
 * Unit tests for `lib/cache/multi-layer.ts` — the L1 (memory) / L2 (IndexedDB)
 * cache layering: hit/miss/stale/eviction, L2→L1 promotion, getOrFetch
 * in-flight coalescing, tag/pattern invalidation, and the stats surface.
 *
 * The module imports `@/lib/observability/metrics` for hit/miss recording;
 * that is mocked here so the tests assert cache behaviour, not metrics
 * bookkeeping. IndexedDB is provided by the in-memory shim in
 * `./idb-shim.ts` — happy-dom has no `indexedDB`, and without the shim every
 * L2 path would silently degrade to a miss and none of the layering below
 * would execute.
 */

import { afterEach, beforeEach, describe, expect, it, mock, setSystemTime } from "bun:test";

const metricsCalls = { hits: 0, misses: 0 };
mock.module("@/lib/observability/metrics", () => ({
  recordCacheHit: () => {
    metricsCalls.hits += 1;
  },
  recordCacheMiss: () => {
    metricsCalls.misses += 1;
  },
}));

import { installIndexedDBShim, resetIndexedDBShim } from "./idb-shim";

installIndexedDBShim();

const { MultiLayerCache, getCache } = await import("@/lib/cache/multi-layer");

const BASE_TIME = Date.parse("2026-06-01T00:00:00Z");

beforeEach(() => {
  setSystemTime(BASE_TIME);
  resetIndexedDBShim();
  metricsCalls.hits = 0;
  metricsCalls.misses = 0;
});

afterEach(() => {
  setSystemTime(new Date(BASE_TIME));
});

describe("MultiLayerCache — L1 memory layer", () => {
  it("returns null on a cold miss and records the miss", async () => {
    const cache = new MultiLayerCache();
    expect(await cache.get("nothing-here")).toBeNull();
    expect(metricsCalls.misses).toBe(1);
    expect(metricsCalls.hits).toBe(0);
  });

  it("serves a stored value from L1 without touching L2", async () => {
    const cache = new MultiLayerCache();
    await cache.set("k1", { payload: 42 }, { ttl: 60_000 });
    expect(await cache.get("k1")).toEqual({ payload: 42 });
    expect(metricsCalls.hits).toBe(1);
    expect(metricsCalls.misses).toBe(0);
  });

  it("treats an expired entry as a miss and drops it from L1", async () => {
    const cache = new MultiLayerCache();
    await cache.set("ttl-key", "value", { ttl: 1_000 });
    setSystemTime(BASE_TIME + 1_500);
    expect(await cache.get("ttl-key")).toBeNull();
    // The expired read must have recorded a miss, not a hit.
    expect(metricsCalls.misses).toBe(1);
    // Re-setting the key works after expiry eviction.
    await cache.set("ttl-key", "fresh", { ttl: 1_000 });
    expect(await cache.get("ttl-key")).toBe("fresh");
  });

  it("evicts the oldest entry when L1 reaches capacity (FIFO)", async () => {
    const cache = new MultiLayerCache(2); // maxSize = 2
    await cache.set("a", 1, { skipIndexedDB: true });
    await cache.set("b", 2, { skipIndexedDB: true });
    await cache.set("c", 3, { skipIndexedDB: true }); // evicts "a"
    expect(await cache.get("a")).toBeNull();
    expect(await cache.get("b")).toBe(2);
    expect(await cache.get("c")).toBe(3);
  });

  it("delete() removes the key from L1", async () => {
    const cache = new MultiLayerCache();
    await cache.set("doomed", 1, { skipIndexedDB: true });
    await cache.delete("doomed");
    expect(await cache.get("doomed")).toBeNull();
  });

  it("deleteByTag() removes only entries carrying the tag", async () => {
    const cache = new MultiLayerCache();
    await cache.set("tagged-1", "x", { tags: ["products"], skipIndexedDB: true });
    await cache.set("tagged-2", "y", { tags: ["products", "lists"], skipIndexedDB: true });
    await cache.set("untagged", "z", { skipIndexedDB: true });

    const removed = await cache.deleteByTag("products");
    expect(removed).toBe(2);
    expect(await cache.get("tagged-1")).toBeNull();
    expect(await cache.get("tagged-2")).toBeNull();
    expect(await cache.get("untagged")).toBe("z");
  });

  it("deleteByPattern() removes keys matching the regex", async () => {
    const cache = new MultiLayerCache();
    await cache.set("products:1", "a", { skipIndexedDB: true });
    await cache.set("products:2", "b", { skipIndexedDB: true });
    await cache.set("users:1", "c", { skipIndexedDB: true });

    const removed = await cache.deleteByPattern(/^products:/);
    expect(removed).toBe(2);
    expect(await cache.get("products:1")).toBeNull();
    expect(await cache.get("users:1")).toBe("c");
  });

  it("clear() empties L1", async () => {
    const cache = new MultiLayerCache();
    await cache.set("one", 1, { skipIndexedDB: true });
    await cache.set("two", 2, { skipIndexedDB: true });
    await cache.clear();
    expect(await cache.get("one")).toBeNull();
    expect(await cache.get("two")).toBeNull();
  });
});

describe("MultiLayerCache — L2 IndexedDB layer and promotion", () => {
  it("writes through to L2 and serves from L2 when L1 is cold", async () => {
    const cache = new MultiLayerCache();
    await cache.set("through", "value", { ttl: 60_000 });
    // A second instance shares the same IndexedDB store but has a cold L1.
    const fresh = new MultiLayerCache();
    expect(await fresh.get("through")).toBe("value");
  });

  it("promotes an L2 hit into L1 so the next read is an L1 hit", async () => {
    const cache = new MultiLayerCache();
    await cache.set("promote-me", "value", { ttl: 60_000 });
    const fresh = new MultiLayerCache();

    metricsCalls.hits = 0;
    expect(await fresh.get("promote-me")).toBe("value"); // L2 hit → promote
    expect(metricsCalls.hits).toBe(1);

    metricsCalls.hits = 0;
    expect(await fresh.get("promote-me")).toBe("value"); // now L1
    expect(metricsCalls.hits).toBe(1);
  });

  it("skipMemory writes only to L2; skipIndexedDB writes only to L1", async () => {
    const memOnly = new MultiLayerCache();
    await memOnly.set("mem-only", 1, { skipIndexedDB: true });
    const fromL2 = new MultiLayerCache();
    expect(await fromL2.get("mem-only")).toBeNull(); // not in L2

    const l2Only = new MultiLayerCache();
    await l2Only.set("l2-only", 2, { skipMemory: true });
    expect(await new MultiLayerCache().get("l2-only")).toBe(2);
  });

  it("treats an expired L2 entry as a miss", async () => {
    const cache = new MultiLayerCache();
    await cache.set("l2-ttl", "value", { ttl: 1_000 });
    setSystemTime(BASE_TIME + 1_500);
    const fresh = new MultiLayerCache();
    expect(await fresh.get("l2-ttl")).toBeNull();
  });

  it("getStats() reports layer sizes, hit rates and the L2 entry count", async () => {
    const cache = new MultiLayerCache();
    await cache.set("s1", 1, { ttl: 60_000 });
    await cache.set("s2", 2, { ttl: 60_000 });
    await cache.get("s1"); // hit
    await cache.get("missing"); // miss

    const stats = await cache.getStats();
    expect(stats.memory.size).toBe(2);
    expect(stats.memory.hits).toBe(1);
    expect(stats.memory.misses).toBe(1);
    expect(stats.memory.hitRate).toBe(0.5);
    expect(stats.indexedDB.size).toBe(2);
    expect(stats.total.hits).toBe(stats.memory.hits + stats.indexedDB.hits);
    expect(stats.total.misses).toBe(stats.memory.misses + stats.indexedDB.misses);
  });
});

describe("MultiLayerCache — getOrFetch", () => {
  it("fetches on a miss, caches the result, and serves from cache after", async () => {
    const cache = new MultiLayerCache();
    let fetches = 0;
    const fetcher = async (): Promise<string> => {
      fetches += 1;
      return "fetched";
    };

    expect(await cache.getOrFetch("go", fetcher)).toBe("fetched");
    expect(fetches).toBe(1);
    expect(await cache.getOrFetch("go", fetcher)).toBe("fetched");
    expect(fetches).toBe(1); // served from cache
  });

  it("coalesces concurrent getOrFetch calls for the same key into one fetch", async () => {
    const cache = new MultiLayerCache();
    let fetches = 0;
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetcher = async (): Promise<number> => {
      fetches += 1;
      await gate;
      return 7;
    };

    const first = cache.getOrFetch("coalesce", fetcher);
    const second = cache.getOrFetch("coalesce", fetcher);
    release?.();

    expect(await first).toBe(7);
    expect(await second).toBe(7);
    expect(fetches).toBe(1);
  });

  it("propagates the fetcher error and clears the pending slot so a retry re-fetches", async () => {
    const cache = new MultiLayerCache();
    let attempts = 0;
    const failing = async (): Promise<never> => {
      attempts += 1;
      throw new Error("network down");
    };

    await expect(cache.getOrFetch("boom", failing)).rejects.toThrow("network down");
    await expect(cache.getOrFetch("boom", failing)).rejects.toThrow("network down");
    expect(attempts).toBe(2); // the pending slot was cleared after the failure
  });

  it("staleWhileRevalidate returns the cached value and refreshes in the background", async () => {
    const cache = new MultiLayerCache();
    await cache.set("swr", "stale", { ttl: 10 });
    setSystemTime(BASE_TIME + 5); // still fresh

    let refreshes = 0;
    const fetcher = async (): Promise<string> => {
      refreshes += 1;
      return "fresh";
    };

    const result = await cache.getOrFetch("swr", fetcher, { staleWhileRevalidate: true });
    expect(result).toBe("stale");
    expect(refreshes).toBe(1);

    // Background refresh settles and updates the cache.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await cache.get("swr")).toBe("fresh");
  });

  it("prefetch() populates the cache and skips the fetcher when already cached", async () => {
    const cache = new MultiLayerCache();
    let fetches = 0;
    const fetcher = async (): Promise<string> => {
      fetches += 1;
      return "prefetched";
    };

    await cache.prefetch("pf", fetcher);
    expect(await cache.get("pf")).toBe("prefetched");
    await cache.prefetch("pf", fetcher); // already cached → no second fetch
    expect(fetches).toBe(1);
  });

  it("prefetch() swallows fetcher errors", async () => {
    const cache = new MultiLayerCache();
    await cache.prefetch("pf-fail", async () => {
      throw new Error("prefetch failed");
    });
    expect(await cache.get("pf-fail")).toBeNull();
  });
});

describe("MultiLayerCache — L2 tag/pattern invalidation", () => {
  /**
   * REGRESSION PIN (was a defect characterization, inverted by the fix):
   * `IndexedDBCache` once stored records as `{ key, entry }` while creating
   * its indexes on the keyPaths "expiresAt" and "tags" — both resolved to
   * `undefined` on the record, so IndexedDB never indexed anything and
   * `deleteByTag` / `cleanupExpired` were L2 no-ops. Records are now stored
   * flattened (`{ key, expiresAt, tags, entry }`), the indexes match, and
   * these tests assert the corrected behaviour. The shim reproduces real
   * IndexedDB semantics (undefined index keys are not indexed), so a
   * regression to the old record shape fails here exactly as it would in a
   * real browser.
   */

  it("deleteByTag() removes matching entries from both L1 and L2", async () => {
    const cache = new MultiLayerCache();
    await cache.set("tagged", "value", { tags: ["products"], ttl: 60_000 });

    const removed = await cache.deleteByTag("products");
    // L1 and L2 each held one matching entry.
    expect(removed).toBe(2);

    // L2 no longer holds the entry: a cold-L1 instance finds nothing.
    const fresh = new MultiLayerCache();
    expect(await fresh.get("tagged")).toBeNull();
  });

  it("deleteByTag() leaves non-matching L2 entries in place", async () => {
    const cache = new MultiLayerCache();
    await cache.set("keep", "value", { tags: ["lists"], ttl: 60_000 });

    const removed = await cache.deleteByTag("products");
    expect(removed).toBe(0);

    const fresh = new MultiLayerCache();
    expect(await fresh.get("keep")).toBe("value");
  });

  it("cleanup() purges expired L2 entries and reports the deletions", async () => {
    const cache = new MultiLayerCache();
    await cache.set("expire-me", "value", { ttl: 10 });
    await cache.set("stay-fresh", "value", { ttl: 60_000 });
    setSystemTime(BASE_TIME + 1_000);

    expect(await cache.cleanup()).toBe(1);

    const fresh = new MultiLayerCache();
    expect(await fresh.get("expire-me")).toBeNull();
    expect(await fresh.get("stay-fresh")).toBe("value");
  });
});

describe("getCache() default instance", () => {
  it("returns the same instance across calls", () => {
    expect(getCache()).toBe(getCache());
  });
});
