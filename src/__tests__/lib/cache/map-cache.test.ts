/**
 * Unit tests for `lib/map-cache.ts` — the geo viewport cache: key generation
 * (rounding / fragmentation), 7-day TTL semantics, invalidation (delete /
 * clear / expired cleanup) and the stats surface.
 *
 * IndexedDB is provided by the in-memory shim in `./idb-shim.ts`; happy-dom
 * has no `indexedDB`, and without the shim every path would silently
 * degrade to a miss and none of the TTL logic below would execute.
 *
 * Note: the module caches its DB connection in a module-level promise, so
 * isolation between tests comes from `clearLocationCache()` (the module's
 * own invalidation API) rather than resetting the shim's database registry.
 */

import { afterEach, beforeEach, describe, expect, it, setSystemTime } from "bun:test";
import type { LocationType } from "@/types/product.types";

import { installIndexedDBShim } from "./idb-shim";

installIndexedDBShim();

const {
  generateViewportCacheKey,
  getCachedLocations,
  setCachedLocations,
  deleteCachedLocations,
  clearLocationCache,
  cleanupExpiredCache,
  getCacheStats,
} = await import("@/lib/map-cache");

const BASE_TIME = Date.parse("2026-06-01T00:00:00Z");
const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

const locations: LocationType[] = [
  { id: 1, post_name: "Food Bank" },
  { id: 2, post_name: "Community Fridge" },
];

beforeEach(async () => {
  setSystemTime(BASE_TIME);
  await clearLocationCache();
});

afterEach(() => {
  setSystemTime(new Date(BASE_TIME));
});

describe("generateViewportCacheKey", () => {
  it("formats the key as type:north,south,east,west with 2-decimal rounding", () => {
    const key = generateViewportCacheKey({ north: 51.504, south: 51.251, east: 0.127, west: -0.128 }, "food");
    expect(key).toBe("food:51.5,51.25,0.13,-0.13");
  });

  it("defaults the type segment to 'all' when no postType is given", () => {
    const key = generateViewportCacheKey({ north: 1, south: 0, east: 1, west: 0 });
    expect(key.startsWith("all:")).toBe(true);
  });

  it("maps bounds inside the same rounding bucket to one key (fragmentation control)", () => {
    const a = generateViewportCacheKey({ north: 51.501, south: 51.499, east: 0.001, west: -0.001 }, "food");
    const b = generateViewportCacheKey({ north: 51.504, south: 51.496, east: 0.004, west: -0.004 }, "food");
    expect(a).toBe(b);
  });

  it("distinguishes bounds that round into different buckets", () => {
    const a = generateViewportCacheKey({ north: 51.504, south: 51, east: 0, west: -1 }, "food");
    const b = generateViewportCacheKey({ north: 51.506, south: 51, east: 0, west: -1 }, "food");
    expect(a).not.toBe(b);
  });

  it("separates cache entries per post type", () => {
    const bounds = { north: 51.5, south: 51, east: 0, west: -1 };
    expect(generateViewportCacheKey(bounds, "food")).not.toBe(generateViewportCacheKey(bounds, "volunteer"));
  });
});

describe("set / get round-trip", () => {
  it("stores and returns locations for a key", async () => {
    await setCachedLocations("all:51.5,51,0,-1", locations);
    expect(await getCachedLocations("all:51.5,51,0,-1")).toEqual(locations);
  });

  it("returns null for an unknown key", async () => {
    expect(await getCachedLocations("never-written")).toBeNull();
  });

  it("keeps entries for different keys independent", async () => {
    await setCachedLocations("key-a", [locations[0]]);
    await setCachedLocations("key-b", [locations[1]]);
    expect(await getCachedLocations("key-a")).toEqual([locations[0]]);
    expect(await getCachedLocations("key-b")).toEqual([locations[1]]);
  });

  it("overwrites an existing key on re-set", async () => {
    await setCachedLocations("key-x", [locations[0]]);
    await setCachedLocations("key-x", [locations[1]]);
    expect(await getCachedLocations("key-x")).toEqual([locations[1]]);
  });
});

describe("TTL (7 days)", () => {
  it("serves an entry exactly at the TTL boundary (age === TTL is still fresh)", async () => {
    await setCachedLocations("boundary", locations);
    setSystemTime(BASE_TIME + SEVEN_DAYS);
    expect(await getCachedLocations("boundary")).toEqual(locations);
  });

  it("rejects an entry one millisecond past the TTL and removes it", async () => {
    await setCachedLocations("stale", locations);
    setSystemTime(BASE_TIME + SEVEN_DAYS + 1);
    expect(await getCachedLocations("stale")).toBeNull();

    // The expired read fires a delete; flush microtasks, then confirm removal.
    for (let i = 0; i < 10; i++) await Promise.resolve();
    const stats = await getCacheStats();
    expect(stats.entryCount).toBe(0);
  });

  it("serves an entry well inside the TTL", async () => {
    await setCachedLocations("fresh", locations);
    setSystemTime(BASE_TIME + 60 * 60 * 1000); // +1 hour
    expect(await getCachedLocations("fresh")).toEqual(locations);
  });
});

describe("invalidation", () => {
  it("deleteCachedLocations removes a single key", async () => {
    await setCachedLocations("doomed", locations);
    await setCachedLocations("survivor", locations);
    await deleteCachedLocations("doomed");
    expect(await getCachedLocations("doomed")).toBeNull();
    expect(await getCachedLocations("survivor")).toEqual(locations);
  });

  it("clearLocationCache empties the store", async () => {
    await setCachedLocations("one", locations);
    await setCachedLocations("two", locations);
    await clearLocationCache();
    expect(await getCachedLocations("one")).toBeNull();
    expect(await getCachedLocations("two")).toBeNull();
    const stats = await getCacheStats();
    expect(stats.entryCount).toBe(0);
    expect(stats.oldestTimestamp).toBeNull();
    expect(stats.newestTimestamp).toBeNull();
  });

  it("cleanupExpiredCache deletes only entries past the TTL", async () => {
    setSystemTime(BASE_TIME);
    await setCachedLocations("old", locations); // timestamp BASE_TIME
    setSystemTime(BASE_TIME + 8 * 24 * 60 * 60 * 1000); // +8 days
    await setCachedLocations("new", locations); // timestamp BASE_TIME+8d

    const deleted = await cleanupExpiredCache();
    expect(deleted).toBe(1);
    expect(await getCachedLocations("old")).toBeNull();
    expect(await getCachedLocations("new")).toEqual(locations);
  });

  it("cleanupExpiredCache reports 0 when nothing is expired", async () => {
    await setCachedLocations("young", locations);
    expect(await cleanupExpiredCache()).toBe(0);
  });
});

describe("getCacheStats", () => {
  it("reports entry count and oldest/newest timestamps", async () => {
    setSystemTime(BASE_TIME);
    await setCachedLocations("a", locations);
    setSystemTime(BASE_TIME + 1000);
    await setCachedLocations("b", locations);

    const stats = await getCacheStats();
    expect(stats.entryCount).toBe(2);
    expect(stats.oldestTimestamp).toBe(BASE_TIME);
    expect(stats.newestTimestamp).toBe(BASE_TIME + 1000);
  });

  it("reports an empty store as zeros", async () => {
    const stats = await getCacheStats();
    expect(stats).toEqual({ entryCount: 0, oldestTimestamp: null, newestTimestamp: null });
  });
});
