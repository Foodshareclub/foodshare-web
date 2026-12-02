import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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

mock.module("@/components/productCard/ProductGrid", () => ({
  ProductGrid: ({ onLoadMore }: { onLoadMore?: () => void }) => (
    <button type="button" onClick={onLoadMore}>
      Load more
    </button>
  ),
}));

mock.module("@/components/navigateButtons/NavigateButtons", () => ({
  default: () => null,
}));

const { HomeClient } = await import("@/app/HomeClient");

let fetchCalls: URL[] = [];
const originalFetch = globalThis.fetch;

function installFetchStub() {
  fetchCalls = [];
  globalThis.fetch = mock(async (input: string | URL | Request) => {
    const url = new URL(String(input), "https://foodshare.test");
    fetchCalls.push(url);
    if (url.pathname === "/api/listings/nearby") {
      return Response.json({
        success: true,
        data: [],
        hasMore: false,
        nextCursor: null,
        radius: Number(url.searchParams.get("radius")),
      });
    }
    return Response.json({ success: true, data: [], hasMore: false, nextCursor: null });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  resolverLocation = null;
  installFetchStub();
});

afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
});

function nearbyCalls() {
  return fetchCalls.filter((url) => url.pathname === "/api/listings/nearby");
}

async function expectOnlyLocalRequests(expectedRadiusMeters: number) {
  await waitFor(() => expect(nearbyCalls().length).toBeGreaterThan(0));
  const nearby = nearbyCalls();
  for (const url of nearby) {
    expect(url.searchParams.get("radius")).toBe(String(expectedRadiusMeters));
  }
  // The global paginated feed is never a fallback for a location tab.
  expect(fetchCalls.some((url) => url.pathname === "/api/listings")).toBe(false);
}

describe("HomeClient local-only feed", () => {
  test("a client-resolved US location with no results shows 40 miles and only fetches 40 miles", async () => {
    resolverLocation = { latitude: 40.7128, longitude: -74.006, country: "US", source: "gps" };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={64374} radiusSource="default" />);

    expect(await screen.findByText("Nothing shared within 40 miles yet")).toBeTruthy();
    await expectOnlyLocalRequests(64374);
  });

  test("a client-resolved metric location with no results shows 40 km and only fetches 40 km", async () => {
    resolverLocation = { latitude: 52.52, longitude: 13.405, country: "DE", source: "gps" };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={40000} radiusSource="default" />);

    expect(await screen.findByText("Nothing shared within 40 km yet")).toBeTruthy();
    await expectOnlyLocalRequests(40000);
  });

  test("an SSR-resolved US location with no results renders 40 miles without a client refetch", () => {
    render(
      <HomeClient
        initialProducts={[]}
        nearbyPosts={[]}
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

    expect(screen.getByText("Nothing shared within 40 miles yet")).toBeTruthy();
    expect(fetchCalls).toHaveLength(0);
  });

  test("an SSR-resolved metric location with no results renders 40 km without a client refetch", () => {
    render(
      <HomeClient
        initialProducts={[]}
        nearbyPosts={[]}
        isLocationFiltered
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

    expect(screen.getByText("Nothing shared within 40 km yet")).toBeTruthy();
    expect(fetchCalls).toHaveLength(0);
  });

  test("keeps the SSR country when a GPS upgrade has no country", async () => {
    // The server resolved New York as US; the client upgrades to Los Angeles
    // coordinates without a country. The radius stays the server's 40 miles,
    // so the unit must stay miles rather than falling back to km.
    resolverLocation = { latitude: 34.0522, longitude: -118.2437, source: "gps" };
    render(
      <HomeClient
        initialProducts={[]}
        nearbyPosts={[]}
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

    expect(await screen.findByText("Nothing shared within 40 miles yet")).toBeTruthy();
    await expectOnlyLocalRequests(64374);
  });

  test("loading more keeps the same local radius and never touches the global feed", async () => {
    render(
      <HomeClient
        initialProducts={[]}
        nearbyPosts={[]}
        isLocationFiltered
        radiusMeters={64374}
        radiusSource="default"
        initialHasMore
        initialNextCursor={{ distance: 100, id: 1 }}
        initialLocation={{
          latitude: 40.7128,
          longitude: -74.006,
          country: "US",
          source: "cookie",
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await expectOnlyLocalRequests(64374);
    expect(nearbyCalls()).toHaveLength(1);
  });

  test("an explicit query radius is preserved exactly", async () => {
    resolverLocation = { latitude: 52.52, longitude: 13.405, country: "DE", source: "gps" };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={25000} radiusSource="explicit" />);

    expect(await screen.findByText("Nothing shared within 25 km yet")).toBeTruthy();
    await expectOnlyLocalRequests(25000);
  });

  test("a 100 km explicit radius survives to the nearby fetch and the rendered empty state", async () => {
    resolverLocation = { latitude: 40.7128, longitude: -74.006, country: "US", source: "gps" };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={100000} radiusSource="explicit" />);

    expect(await screen.findByText("Nothing shared within 62.1 miles yet")).toBeTruthy();
    // 100 km is the metric value the URL requested. In a US unit context the
    // empty state formats it in miles; the fetch must still carry 100000 m.
    await expectOnlyLocalRequests(100000);
  });

  test("a saved profile radius is preserved instead of being replaced by the regional default", async () => {
    resolverLocation = { latitude: 40.7128, longitude: -74.006, country: "US", source: "gps" };
    render(<HomeClient initialProducts={[]} productType="food" radiusMeters={5000} radiusSource="profile" />);

    expect(await screen.findByText("Nothing shared within 3.1 miles yet")).toBeTruthy();
    await expectOnlyLocalRequests(5000);
  });
});
