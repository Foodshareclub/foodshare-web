import { beforeEach, describe, expect, mock, test } from "bun:test";
import type { ReactElement } from "react";

const nearbyCalls: Array<{ radiusMeters: number; postType: string }> = [];
const paginatedCalls: unknown[][] = [];
let serverLocation: {
  lat: number;
  lng: number;
  radius: number;
  country?: string;
  city?: string;
  source: "cookie" | "manual";
  approximate: boolean;
} | null = null;
let dbRadiusMeters = 40000;

mock.module("@/lib/location/server-location", () => ({
  resolveServerLocation: async () => serverLocation,
}));

mock.module("@/lib/location/default-distance", () => ({
  getDefaultSearchDistance: async () => ({
    unit: dbRadiusMeters === 64374 ? "miles" : "km",
    distance: 40,
    radiusMeters: dbRadiusMeters,
    radiusKm: dbRadiusMeters / 1000,
    source: "db_rpc",
  }),
}));

mock.module("@/lib/data/nearby-posts", () => ({
  getNearbyPosts: async (options: { radiusMeters: number; postType: string }) => {
    nearbyCalls.push({ radiusMeters: options.radiusMeters, postType: options.postType });
    return { data: [], hasMore: false, nextCursor: null };
  },
}));

mock.module("@/lib/data/products", () => ({
  getProductsPaginated: async (...args: unknown[]) => {
    paginatedCalls.push(args);
    return { data: [], hasMore: false, nextCursor: null };
  },
}));

mock.module("@/lib/data/challenges", () => ({
  getChallenges: async () => [],
}));

mock.module("@/lib/data/auth", () => ({
  getAuthSession: async () => ({ user: null }),
}));

const { default: CategoryPageContent } = await import("@/app/food/CategoryPageContent");

function homeClientProps(result: unknown): Record<string, unknown> {
  const suspense = result as ReactElement<{ children: ReactElement<Record<string, unknown>> }>;
  return suspense.props.children.props;
}

beforeEach(() => {
  nearbyCalls.length = 0;
  paginatedCalls.length = 0;
  dbRadiusMeters = 40000;
  serverLocation = null;
});

describe("category feed policy", () => {
  test("SSR location with an empty nearby result fetches exactly once at the requested radius", async () => {
    // The regional default is 40 miles, but the explicit 25 km radius must win.
    dbRadiusMeters = 64374;
    serverLocation = {
      lat: 40.7128,
      lng: -74.006,
      radius: 25000,
      country: "US",
      source: "cookie",
      approximate: false,
    };

    const result = await CategoryPageContent({
      type: "food",
      searchParams: Promise.resolve({ lat: "40.7128", lng: "-74.006", radius: "25000" }),
    });
    const props = homeClientProps(result);

    expect(nearbyCalls).toEqual([{ radiusMeters: 25000, postType: "food" }]);
    expect(paginatedCalls).toHaveLength(0);
    expect(props.isLocationFiltered).toBe(true);
    expect(props.radiusMeters).toBe(25000);
    expect(props.radiusSource).toBe("explicit");
    expect(props.nearbyPosts).toEqual([]);
    expect((props.initialLocation as { country: string }).country).toBe("US");
  });

  test("a 100 km explicit radius wins over the location radius and reaches the HomeClient shell", async () => {
    serverLocation = {
      lat: 40.7128,
      lng: -74.006,
      // Deliberately disagree with the URL: the shared resolver, not the
      // location helper, must decide the effective radius used by the feed.
      radius: 50000,
      country: "US",
      source: "manual",
      approximate: false,
    };

    const result = await CategoryPageContent({
      type: "food",
      searchParams: Promise.resolve({ lat: "40.7128", lng: "-74.006", radius: "100000" }),
    });
    const props = homeClientProps(result);

    // The old 50 km parser cap would have turned this into 50000 here.
    expect(nearbyCalls).toEqual([{ radiusMeters: 100000, postType: "food" }]);
    expect(paginatedCalls).toHaveLength(0);
    expect(props.radiusMeters).toBe(100000);
    expect(props.radiusSource).toBe("explicit");
    expect(props.nearbyPosts).toEqual([]);
  });

  test("a listing tab with no resolvable location renders the local shell and never the global feed", async () => {
    const result = await CategoryPageContent({
      type: "food",
      searchParams: Promise.resolve({}),
    });
    const props = homeClientProps(result);

    expect(nearbyCalls).toHaveLength(0);
    expect(paginatedCalls).toHaveLength(0);
    expect(props.initialProducts).toEqual([]);
    expect(props.initialHasMore).toBe(false);
    expect(props.radiusMeters).toBe(40000);
    expect(props.isLocationFiltered).toBeUndefined();
  });

  test("distance=any remains the explicit path to the global feed", async () => {
    await CategoryPageContent({
      type: "food",
      searchParams: Promise.resolve({ distance: "any" }),
    });

    expect(paginatedCalls).toHaveLength(1);
    expect(nearbyCalls).toHaveLength(0);
  });
});
