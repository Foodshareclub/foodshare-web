import { beforeEach, describe, expect, mock, test } from "bun:test";

/**
 * Unit tests for the listing search context builder
 * (src/lib/location/listing-search-context.ts).
 *
 * The consumer tests (category-feed-policy, home-radius) pin the radius
 * precedence matrix end-to-end through the pages; these tests pin the
 * resolver's own assembly: the profile-radius normalization guards, the
 * resolveLocation=false shell, the "no DB lookup when a location resolved"
 * invariant, and the malformed-radius fall-through.
 *
 * search-radius stays REAL (it is the pure policy under test's contract);
 * auth session, server location and the DB default distance are mocked
 * boundaries whose calls are recorded.
 */

interface RecordedLocationCall {
  searchParams: { lat?: string; lng?: string; radius?: string; distance?: string };
  defaultRadius?: number;
}

let authSession: { user: { profile: { search_radius_km: number | null } | null } | null } = { user: null };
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

const locationCalls: RecordedLocationCall[] = [];
let dbCalls = 0;

mock.module("@/lib/data/auth", () => ({
  getAuthSession: async () => authSession,
}));

mock.module("@/lib/location/server-location", () => ({
  resolveServerLocation: async (args: RecordedLocationCall) => {
    locationCalls.push(args);
    return serverLocation;
  },
}));

mock.module("@/lib/location/default-distance", () => ({
  getDefaultSearchDistance: async () => {
    dbCalls += 1;
    return {
      unit: dbRadiusMeters === 64374 ? "miles" : "km",
      distance: 40,
      radiusMeters: dbRadiusMeters,
      radiusKm: dbRadiusMeters / 1000,
      source: "db_rpc",
    };
  },
}));

const { resolveListingSearchContext } = await import("@/lib/location/listing-search-context");

const LOCATION = {
  lat: 40.7128,
  lng: -74.006,
  radius: 25000,
  country: "US",
  source: "cookie",
  approximate: false,
} as const;

beforeEach(() => {
  authSession = { user: null };
  serverLocation = null;
  dbRadiusMeters = 40000;
  locationCalls.length = 0;
  dbCalls = 0;
});

describe("resolveListingSearchContext — radius precedence", () => {
  test("an explicit URL radius wins over profile, location and DB default", async () => {
    authSession = { user: { profile: { search_radius_km: 5 } } };
    serverLocation = { ...LOCATION };

    const context = await resolveListingSearchContext({
      searchParams: { lat: "40.7128", lng: "-74.006", radius: "12000" },
    });

    expect(context.radiusMeters).toBe(12000);
    expect(context.radiusSource).toBe("explicit");
  });

  test("an explicit radius is clamped through the shared parser", async () => {
    serverLocation = { ...LOCATION };

    const high = await resolveListingSearchContext({ searchParams: { radius: "999999" } });
    expect(high.radiusMeters).toBe(160000);
    expect(high.radiusSource).toBe("explicit");

    const low = await resolveListingSearchContext({ searchParams: { radius: "10" } });
    expect(low.radiusMeters).toBe(100);
    expect(low.radiusSource).toBe("explicit");
  });

  test("a malformed or empty radius falls through to the next source", async () => {
    serverLocation = { ...LOCATION };

    const malformed = await resolveListingSearchContext({ searchParams: { radius: "abc" } });
    expect(malformed.radiusMeters).toBe(25000);
    expect(malformed.radiusSource).toBe("default");

    const empty = await resolveListingSearchContext({ searchParams: { radius: "  " } });
    expect(empty.radiusMeters).toBe(25000);
    expect(empty.radiusSource).toBe("default");
  });

  test("a saved profile radius is converted km→m and beats location and DB default", async () => {
    authSession = { user: { profile: { search_radius_km: 5 } } };
    serverLocation = { ...LOCATION };
    dbRadiusMeters = 64374;

    const context = await resolveListingSearchContext({
      searchParams: { lat: "40.7128", lng: "-74.006" },
    });

    expect(context.radiusMeters).toBe(5000);
    expect(context.radiusSource).toBe("profile");
  });

  test("a fractional profile radius converts exactly", async () => {
    authSession = { user: { profile: { search_radius_km: 2.5 } } };

    const context = await resolveListingSearchContext({ searchParams: {} });

    expect(context.radiusMeters).toBe(2500);
    expect(context.radiusSource).toBe("profile");
  });

  test("a zero, negative or null profile radius is ignored", async () => {
    serverLocation = { ...LOCATION };

    for (const search_radius_km of [0, -5, null]) {
      authSession = { user: { profile: { search_radius_km } } };
      locationCalls.length = 0;

      const context = await resolveListingSearchContext({ searchParams: {} });

      expect(context.radiusSource).toBe("default");
      expect(context.radiusMeters).toBe(25000);
      // The guard must also keep a non-positive preference out of the
      // location resolver's defaultRadius.
      expect(locationCalls[0]?.defaultRadius).toBeUndefined();
    }
  });

  test("a signed-in user without a profile falls back like an anonymous one", async () => {
    authSession = { user: { profile: null } };
    serverLocation = { ...LOCATION };

    const context = await resolveListingSearchContext({ searchParams: {} });

    expect(context.radiusSource).toBe("default");
    expect(context.radiusMeters).toBe(25000);
  });
});

describe("resolveListingSearchContext — location resolution", () => {
  test("the profile radius is handed to the location resolver as defaultRadius", async () => {
    authSession = { user: { profile: { search_radius_km: 5 } } };
    serverLocation = { ...LOCATION };

    await resolveListingSearchContext({ searchParams: { lat: "1", lng: "2" } });

    expect(locationCalls).toHaveLength(1);
    expect(locationCalls[0]?.defaultRadius).toBe(5000);
    expect(locationCalls[0]?.searchParams).toEqual({ lat: "1", lng: "2" });
  });

  test("a resolved location is passed through untouched", async () => {
    serverLocation = { ...LOCATION };

    const context = await resolveListingSearchContext({ searchParams: {} });

    expect(context.locationParams).toEqual(LOCATION);
  });

  test("a resolved location's radius is used and the DB default is never consulted", async () => {
    serverLocation = { ...LOCATION };
    dbRadiusMeters = 64374;

    const context = await resolveListingSearchContext({ searchParams: {} });

    expect(context.radiusMeters).toBe(25000);
    expect(context.radiusSource).toBe("default");
    // resolveServerLocation already resolved the radius for a real location,
    // so the regional database default must not be looked up.
    expect(dbCalls).toBe(0);
  });

  test("an explicit radius beats the location radius without a DB lookup", async () => {
    serverLocation = { ...LOCATION };

    const context = await resolveListingSearchContext({ searchParams: { radius: "12000" } });

    expect(context.radiusMeters).toBe(12000);
    expect(context.radiusSource).toBe("explicit");
    expect(dbCalls).toBe(0);
  });

  test("an unresolvable location falls back to the regional DB default", async () => {
    serverLocation = null;
    dbRadiusMeters = 64374;

    const context = await resolveListingSearchContext({ searchParams: { distance: "any" } });

    expect(context.locationParams).toBeNull();
    expect(context.radiusMeters).toBe(64374);
    expect(context.radiusSource).toBe("default");
    expect(dbCalls).toBe(1);
  });
});

describe("resolveListingSearchContext — resolveLocation=false shell", () => {
  test("skips location resolution and uses the DB default (challenge/forum tabs)", async () => {
    const context = await resolveListingSearchContext({ searchParams: {}, resolveLocation: false });

    expect(locationCalls).toHaveLength(0);
    expect(context.locationParams).toBeNull();
    expect(context.radiusMeters).toBe(40000);
    expect(context.radiusSource).toBe("default");
    expect(dbCalls).toBe(1);
  });

  test("an explicit radius still wins in the no-location shell", async () => {
    const context = await resolveListingSearchContext({
      searchParams: { radius: "12000" },
      resolveLocation: false,
    });

    expect(locationCalls).toHaveLength(0);
    expect(context.locationParams).toBeNull();
    expect(context.radiusMeters).toBe(12000);
    expect(context.radiusSource).toBe("explicit");
  });

  test("a saved profile radius wins over the DB default in the no-location shell", async () => {
    authSession = { user: { profile: { search_radius_km: 5 } } };

    const context = await resolveListingSearchContext({
      searchParams: {},
      resolveLocation: false,
    });

    expect(context.radiusMeters).toBe(5000);
    expect(context.radiusSource).toBe("profile");
  });

  test("defaults to resolving the location when the flag is omitted", async () => {
    serverLocation = { ...LOCATION };

    const context = await resolveListingSearchContext({ searchParams: {} });

    expect(locationCalls).toHaveLength(1);
    expect(context.locationParams).toEqual(LOCATION);
  });
});

describe("resolveListingSearchContext — output shape", () => {
  test("returns exactly locationParams, radiusMeters and radiusSource", async () => {
    serverLocation = { ...LOCATION };

    const context = await resolveListingSearchContext({ searchParams: {} });

    expect(Object.keys(context).sort()).toEqual(["locationParams", "radiusMeters", "radiusSource"]);
  });
});
