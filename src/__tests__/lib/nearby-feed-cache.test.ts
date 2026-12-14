import { beforeEach, describe, expect, test } from "bun:test";
import type { NearbyPost } from "@/lib/data/nearby-posts";
import { readNearbyFeedSnapshot, saveNearbyFeedSnapshot } from "@/lib/location/nearby-feed-cache";

const STORAGE_KEY = "***";

function makePost(id: number): NearbyPost {
  return {
    id,
    profile_id: "profile-1",
    post_name: `Surplus ${id}`,
    post_description: "Description",
    post_type: "food",
    post_address: "123 Main St",
    post_stripped_address: "123 Main St",
    location_json: null,
    images: null,
    available_hours: "Anytime",
    is_active: true,
    is_arranged: false,
    post_views: 0,
    post_like_counter: 0,
    condition: "good",
    transportation: "pickup",
    created_at: "2026-12-14T00:00:00Z",
    updated_at: "2026-12-14T00:00:00Z",
    distance_meters: 100,
  };
}

function saveFoodSnapshot(posts: NearbyPost[], radiusMeters = 5000, country: string | null = "US") {
  saveNearbyFeedSnapshot({
    productType: "food",
    lat: 40.7128,
    lng: -74.006,
    radiusMeters,
    country,
    posts,
    hasMore: false,
    nextCursor: null,
  });
}

describe("nearby-feed-cache", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  test("round-trips a saved snapshot", () => {
    saveFoodSnapshot([makePost(1), makePost(2)]);
    const read = readNearbyFeedSnapshot("food");
    expect(read).not.toBeNull();
    expect(read?.version).toBe(1);
    expect(read?.productType).toBe("food");
    expect(read?.radiusMeters).toBe(5000);
    expect(read?.country).toBe("US");
    expect(read?.lat).toBe(40.7128);
    expect(read?.lng).toBe(-74.006);
    expect(read?.posts.map((post) => post.id)).toEqual([1, 2]);
    expect(read?.hasMore).toBe(false);
    expect(read?.nextCursor).toBeNull();
    expect(typeof read?.savedAt).toBe("number");
  });

  test("the newest confirmed feed wins, an empty page included", () => {
    saveFoodSnapshot([makePost(1)]);
    saveFoodSnapshot([]);
    const read = readNearbyFeedSnapshot("food");
    expect(read?.posts).toEqual([]);
  });

  test("a snapshot never surfaces under another product type", () => {
    saveFoodSnapshot([makePost(1)]);
    expect(readNearbyFeedSnapshot("thing")).toBeNull();
  });

  test("corrupt JSON reads as no snapshot", () => {
    window.localStorage.setItem(STORAGE_KEY, "{not json");
    expect(readNearbyFeedSnapshot("food")).toBeNull();
  });

  test("a foreign snapshot version is not misread", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 999,
        productType: "food",
        lat: 1,
        lng: 1,
        radiusMeters: 100,
        country: null,
        posts: [],
        hasMore: false,
        nextCursor: null,
        savedAt: 1,
      }),
    );
    expect(readNearbyFeedSnapshot("food")).toBeNull();
  });

  test("a post without an id cannot render and voids the snapshot", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        productType: "food",
        lat: 1,
        lng: 1,
        radiusMeters: 100,
        country: null,
        posts: [{ post_name: "no id" }],
        hasMore: false,
        nextCursor: null,
        savedAt: 1,
      }),
    );
    expect(readNearbyFeedSnapshot("food")).toBeNull();
  });

  test("a non-positive radius voids the snapshot", () => {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        version: 1,
        productType: "food",
        lat: 1,
        lng: 1,
        radiusMeters: 0,
        country: null,
        posts: [],
        hasMore: false,
        nextCursor: null,
        savedAt: 1,
      }),
    );
    expect(readNearbyFeedSnapshot("food")).toBeNull();
  });

  test("a storage failure on write never throws", () => {
    const original = window.localStorage.setItem;
    window.localStorage.setItem = () => {
      throw new Error("quota exceeded");
    };
    try {
      expect(() => saveFoodSnapshot([makePost(1)])).not.toThrow();
    } finally {
      window.localStorage.setItem = original;
    }
  });
});
