import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import type { NearbyPost } from "@/lib/data/nearby-posts";
import { readNearbyFeedSnapshot, saveNearbyFeedSnapshot } from "@/lib/location/nearby-feed-cache";

type MockLocation = {
  latitude: number;
  longitude: number;
  country?: string;
  source?: "gps" | "ip" | "cookie" | "manual";
  approximate?: boolean;
};

let resolverLocation: MockLocation | null = null;

const emptyParams = new URLSearchParams();

mock.module("next/navigation", () => ({
  useRouter: () => ({
    push: mock(),
    replace: mock(),
    refresh: mock(),
    back: mock(),
    forward: mock(),
    prefetch: mock(),
  }),
  useSearchParams: () => emptyParams,
  usePathname: () => "/food",
  redirect: mock(),
  notFound: mock(),
}));

mock.module("@/hooks/useLocationResolver", () => ({
  useLocationResolver: () => ({
    location: resolverLocation,
    status: resolverLocation ? "ready" : "idle",
    permissionState: "granted",
    isApproximate: Boolean(resolverLocation?.approximate),
    requestPreciseLocation: async () => null,
  }),
}));

mock.module("@/hooks/useAuth", () => ({
  useAuth: () => ({ isAuth: false, user: null }),
}));

mock.module("@/components/modals/AuthenticationUser/AuthenticationUserModal", () => ({
  default: () => null,
}));

// Renders the product names so the tests can assert what the feed actually
// shows — cached items, SSR items, or neither.
mock.module("@/components/productCard/ProductGrid", () => ({
  ProductGrid: ({ products }: { products: { id: number; post_name: string }[] }) => (
    <div>
      {products.map((product) => (
        <div key={product.id}>{product.post_name}</div>
      ))}
    </div>
  ),
}));

mock.module("@/components/navigateButtons/NavigateButtons", () => ({
  default: () => null,
}));

const { HomeClient } = await import("@/app/HomeClient");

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

type FetchPlan = { mode: "ok"; data: NearbyPost[] } | { mode: "fail" };
let fetchPlan: FetchPlan = { mode: "ok", data: [] };

let fetchCalls: URL[] = [];
const originalFetch = globalThis.fetch;

function installFetchStub() {
  fetchCalls = [];
  globalThis.fetch = mock(async (input: string | URL | Request) => {
    const url = new URL(String(input), "https://foodshare.test");
    fetchCalls.push(url);
    if (fetchPlan.mode === "fail") {
      // What fetch does when the network is gone.
      throw new TypeError("Network request failed");
    }
    if (url.pathname === "/api/listings/nearby") {
      return Response.json({
        success: true,
        data: fetchPlan.data,
        hasMore: false,
        nextCursor: null,
        radius: Number(url.searchParams.get("radius")),
      });
    }
    return Response.json({
      success: true,
      data: [],
      hasMore: false,
      nextCursor: null,
    });
  }) as unknown as typeof fetch;
}

function setOnline(isOnline: boolean) {
  Object.defineProperty(navigator, "onLine", {
    value: isOnline,
    writable: true,
    configurable: true,
  });
}

function nearbyCalls() {
  return fetchCalls.filter((url) => url.pathname === "/api/listings/nearby");
}

beforeEach(() => {
  resolverLocation = null;
  fetchPlan = { mode: "ok", data: [] };
  window.localStorage.clear();
  setOnline(true);
  installFetchStub();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  window.localStorage.clear();
  setOnline(true);
});

describe("HomeClient offline geofence feed", () => {
  test("the server-rendered geofence feed seeds the offline snapshot", () => {
    render(
      <HomeClient
        initialProducts={[]}
        nearbyPosts={[makePost(11)]}
        isLocationFiltered
        radiusMeters={25000}
        radiusSource="profile"
        initialLocation={{
          latitude: 52.52,
          longitude: 13.405,
          country: "DE",
          source: "cookie",
        }}
      />,
    );

    // A cookie-location visitor never runs a client fetch, so the SSR feed is
    // the only chance to seed the last-known state.
    expect(fetchCalls).toHaveLength(0);
    const snapshot = readNearbyFeedSnapshot("food");
    expect(snapshot).not.toBeNull();
    expect(snapshot?.radiusMeters).toBe(25000);
    expect(snapshot?.country).toBe("DE");
    expect(snapshot?.lat).toBe(52.52);
    expect(snapshot?.lng).toBe(13.405);
    expect(snapshot?.posts.map((post) => post.id)).toEqual([11]);
  });

  test("a failed server feed confirms nothing and seeds no snapshot", () => {
    render(
      <HomeClient
        initialProducts={[]}
        nearbyPosts={[]}
        isLocationFiltered
        initialLoadFailed
        radiusMeters={40000}
        radiusSource="default"
        initialLocation={{
          latitude: 52.52,
          longitude: 13.405,
          country: "DE",
          source: "cookie",
        }}
      />,
    );

    expect(readNearbyFeedSnapshot("food")).toBeNull();
  });

  test("a confirmed client page is saved for the next offline visit", async () => {
    resolverLocation = {
      latitude: 52.52,
      longitude: 13.405,
      country: "DE",
      source: "gps",
    };
    fetchPlan = { mode: "ok", data: [makePost(12)] };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={40000} radiusSource="default" />);

    expect(await screen.findByText("Surplus 12")).toBeTruthy();
    const snapshot = readNearbyFeedSnapshot("food");
    expect(snapshot).not.toBeNull();
    expect(snapshot?.posts.map((post) => post.id)).toEqual([12]);
    expect(snapshot?.radiusMeters).toBe(40000);
    expect(snapshot?.lat).toBe(52.52);
    expect(snapshot?.lng).toBe(13.405);
  });

  test("offline, a failed fetch restores the cached items", async () => {
    saveNearbyFeedSnapshot({
      productType: "food",
      lat: 40.7128,
      lng: -74.006,
      radiusMeters: 5000,
      country: "US",
      posts: [makePost(13)],
      hasMore: false,
      nextCursor: null,
    });
    setOnline(false);
    fetchPlan = { mode: "fail" };
    resolverLocation = {
      latitude: 40.7128,
      longitude: -74.006,
      country: "US",
      source: "gps",
    };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={40000} radiusSource="default" />);

    // The live read is attempted first; only its offline failure hydrates.
    expect(await screen.findByText("Surplus 13")).toBeTruthy();
    expect(nearbyCalls()).toHaveLength(1);
  });

  test("offline with an empty cached page, the last-known radius replaces the tab default", async () => {
    saveNearbyFeedSnapshot({
      productType: "food",
      lat: 40.7128,
      lng: -74.006,
      radiusMeters: 5000,
      country: "US",
      posts: [],
      hasMore: false,
      nextCursor: null,
    });
    setOnline(false);
    fetchPlan = { mode: "fail" };
    resolverLocation = { latitude: 40.7128, longitude: -74.006, source: "gps" };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={100000} radiusSource="explicit" />);

    // The cached 5 km / US page wins over the tab's 100 km default: the
    // empty state must show the radius the feed was last searched at.
    expect(await screen.findByText("Nothing shared within 3.1 miles yet")).toBeTruthy();
    expect(screen.queryByText("Nothing shared within 100 km yet")).toBeNull();
  });

  test("an online fetch failure keeps current behavior and never hydrates", async () => {
    saveNearbyFeedSnapshot({
      productType: "food",
      lat: 40.7128,
      lng: -74.006,
      radiusMeters: 5000,
      country: "US",
      posts: [makePost(14)],
      hasMore: false,
      nextCursor: null,
    });
    setOnline(true);
    fetchPlan = { mode: "fail" };
    resolverLocation = { latitude: 40.7128, longitude: -74.006, source: "gps" };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={100000} radiusSource="explicit" />);

    // The live read fails while online: the tab keeps its current behavior —
    // no cached items surface, and the location-filtered empty state is never
    // established because the live fetch never confirmed a location.
    await waitFor(() => expect(nearbyCalls()).toHaveLength(1));
    expect(screen.queryByText("Surplus 14")).toBeNull();
    expect(screen.queryByText(/Nothing shared within/)).toBeNull();
  });

  test("a visible feed is never replaced by the cache", async () => {
    // The server confirmed a New York feed; the client upgrades to Los Angeles
    // coordinates and that refetch fails offline. The confirmed SSR page stays
    // on screen instead of being swapped for an older cached one.
    saveNearbyFeedSnapshot({
      productType: "food",
      lat: 34.0522,
      lng: -118.2437,
      radiusMeters: 5000,
      country: "US",
      posts: [makePost(13)],
      hasMore: false,
      nextCursor: null,
    });
    setOnline(false);
    fetchPlan = { mode: "fail" };
    resolverLocation = {
      latitude: 34.0522,
      longitude: -118.2437,
      source: "gps",
    };
    render(
      <HomeClient
        initialProducts={[]}
        nearbyPosts={[makePost(15)]}
        isLocationFiltered
        radiusMeters={64374}
        radiusSource="default"
        initialLocation={{
          latitude: 40.7128,
          longitude: -74.006,
          country: "US",
          source: "cookie",
        }}
      />,
    );

    expect(screen.getByText("Surplus 15")).toBeTruthy();
    await waitFor(() => expect(nearbyCalls().length).toBeGreaterThan(0));
    expect(screen.getByText("Surplus 15")).toBeTruthy();
    expect(screen.queryByText("Surplus 13")).toBeNull();
  });
});
