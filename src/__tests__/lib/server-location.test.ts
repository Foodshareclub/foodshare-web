import { beforeEach, describe, expect, it, mock } from "bun:test";
import { LOCATION_COOKIE_NAME, serializeLocationCookie } from "@/lib/location/approximate-location";

// Per-test state for next/headers
let mockHeaders = new Map<string, string>();
let mockCookies = new Map<string, string>();
let mockIpLocation: {
  latitude: number;
  longitude: number;
  city?: string;
  country?: string;
  source: "ip";
  approximate: boolean;
} | null = null;

mock.module("next/headers", () => ({
  headers: () => Promise.resolve(mockHeaders),
  cookies: () =>
    Promise.resolve({
      get: (name: string) => (mockCookies.has(name) ? { value: mockCookies.get(name)! } : undefined),
      set: (name: string, value: string) => mockCookies.set(name, value),
      has: (name: string) => mockCookies.has(name),
    }),
}));

// The public-IP fallback is a network call; unit tests must never make it.
mock.module("@/lib/location/ip-geolocator", () => ({
  resolvePublicIpLocation: async () => mockIpLocation,
}));

const { resolveServerLocation } = await import("@/lib/location/server-location");

beforeEach(() => {
  mockHeaders.clear();
  mockCookies.clear();
  mockIpLocation = null;
});

describe("resolveServerLocation (Zero-Hardcoding Architecture)", () => {
  it("prioritizes legitimate direct URL search parameters", async () => {
    mockCookies.clear();
    mockHeaders.clear();

    const result = await resolveServerLocation({
      searchParams: { lat: "48.8566", lng: "2.3522", radius: "3000" },
      defaultRadius: 5000,
    });

    expect(result).not.toBeNull();
    expect(result?.lat).toBeCloseTo(48.8566, 4);
    expect(result?.lng).toBeCloseTo(2.3522, 4);
    expect(result?.radius).toBe(3000);
    expect(result?.source).toBe("manual");
    expect(result?.approximate).toBe(false);
  });

  it("uses the edge country for a manual US radius and unit", async () => {
    mockHeaders.set("cf-ipcountry", "US");

    const result = await resolveServerLocation({
      searchParams: { lat: "40.7128", lng: "-74.006" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(64374);
    expect(result?.country).toBe("US");
    expect(result?.source).toBe("manual");
  });

  it("uses the edge country for a manual metric radius", async () => {
    mockHeaders.set("x-vercel-ip-country", "DE");

    const result = await resolveServerLocation({
      searchParams: { lat: "48.1351", lng: "11.5820" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(40000);
    expect(result?.country).toBe("DE");
  });

  it("keeps an explicit manual radius while attaching the country", async () => {
    mockHeaders.set("cf-ipcountry", "US");

    const result = await resolveServerLocation({
      searchParams: { lat: "40.7128", lng: "-74.006", radius: "25000" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(25000);
    expect(result?.country).toBe("US");
  });

  it("uses the cookie country for a manual link when edge headers are absent", async () => {
    mockCookies.set(
      LOCATION_COOKIE_NAME,
      serializeLocationCookie({
        latitude: 38.5816,
        longitude: -121.4944,
        city: "Sacramento",
        country: "US",
        source: "ip",
        approximate: true,
      }),
    );

    const result = await resolveServerLocation({
      searchParams: { lat: "40.7128", lng: "-74.006" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(64374);
    expect(result?.country).toBe("US");
    expect(result?.source).toBe("manual");
  });

  it("never turns an invalid manual radius into NaN", async () => {
    const invalid = await resolveServerLocation({
      searchParams: { lat: "40.7128", lng: "-74.006", radius: "abc" },
    });
    const zero = await resolveServerLocation({
      searchParams: { lat: "40.7128", lng: "-74.006", radius: "0" },
    });

    expect(invalid?.radius).toBe(40000);
    expect(Number.isFinite(invalid?.radius)).toBe(true);
    expect(zero?.radius).toBe(100);
  });

  it("rejects legacy hardcoded Berlin coordinates in URL search parameters", async () => {
    mockCookies.clear();
    mockHeaders.clear();

    const result = await resolveServerLocation({
      searchParams: { lat: "52.520000", lng: "13.405000", radius: "5000" },
      defaultRadius: 5000,
    });

    // Stale auto-injected URL is rejected; returns null
    expect(result).toBeNull();
  });

  it("returns null if distance=any is explicitly specified", async () => {
    mockCookies.clear();
    mockHeaders.clear();

    const result = await resolveServerLocation({
      searchParams: { distance: "any", lat: "48.8566", lng: "2.3522" },
      defaultRadius: 5000,
    });

    expect(result).toBeNull();
  });

  it("falls back to location cookie if URL coords are absent", async () => {
    mockCookies.clear();
    mockHeaders.clear();

    const cookieData = serializeLocationCookie({
      latitude: 38.5816,
      longitude: -121.4944,
      city: "Sacramento",
      country: "US",
      source: "ip",
      approximate: true,
    });
    mockCookies.set(LOCATION_COOKIE_NAME, cookieData);

    const result = await resolveServerLocation({
      searchParams: {},
      defaultRadius: 5000,
    });

    expect(result).not.toBeNull();
    expect(result?.lat).toBeCloseTo(38.5816, 2);
    expect(result?.lng).toBeCloseTo(-121.4944, 2);
    expect(result?.city).toBe("Sacramento");
    expect(result?.country).toBe("US");
    expect(result?.source).toBe("ip");
    expect(result?.approximate).toBe(true);
  });

  it("honors an explicit radius when the location comes from the cookie", async () => {
    mockCookies.set(
      LOCATION_COOKIE_NAME,
      serializeLocationCookie({
        latitude: 38.5816,
        longitude: -121.4944,
        city: "Sacramento",
        country: "US",
        source: "ip",
        approximate: true,
      }),
    );

    const result = await resolveServerLocation({
      searchParams: { radius: "25000" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(25000);
    expect(result?.country).toBe("US");
    expect(result?.lat).toBeCloseTo(38.5816, 2);
  });

  it("honors an explicit radius when the location comes from edge headers", async () => {
    mockHeaders.set("cf-iplatitude", "48.1351");
    mockHeaders.set("cf-iplongitude", "11.5820");
    mockHeaders.set("cf-ipcountry", "DE");

    const result = await resolveServerLocation({
      searchParams: { radius: "25000" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(25000);
    expect(result?.country).toBe("DE");
  });

  it("ignores an unknown edge country in favour of a valid cookie country", async () => {
    mockHeaders.set("cf-ipcountry", "XX");
    mockCookies.set(
      LOCATION_COOKIE_NAME,
      serializeLocationCookie({
        latitude: 38.5816,
        longitude: -121.4944,
        city: "Sacramento",
        country: "US",
        source: "ip",
        approximate: true,
      }),
    );

    const result = await resolveServerLocation({
      searchParams: { lat: "40.7128", lng: "-74.006" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(64374);
    expect(result?.country).toBe("US");
  });

  it("unconditionally rejects legacy Berlin fallback cookie", async () => {
    mockCookies.clear();
    mockHeaders.clear();

    const staleCookie = serializeLocationCookie({
      latitude: 52.52,
      longitude: 13.405,
      city: "Berlin",
      country: "DE",
      source: "ip",
      approximate: true,
    });
    mockCookies.set(LOCATION_COOKIE_NAME, staleCookie);

    const result = await resolveServerLocation({
      searchParams: {},
      defaultRadius: 5000,
    });

    expect(result).toBeNull();
  });

  it("falls back to public IP geolocation when cookie and edge headers are absent", async () => {
    mockCookies.clear();
    mockHeaders.clear();
    mockIpLocation = {
      latitude: 38.5816,
      longitude: -121.4944,
      city: "Sacramento",
      country: "US",
      source: "ip",
      approximate: true,
    };

    const result = await resolveServerLocation({
      searchParams: {},
      defaultRadius: 5000,
    });

    expect(result).not.toBeNull();
    expect(result?.lat).toBeCloseTo(38.5816, 4);
    expect(result?.lng).toBeCloseTo(-121.4944, 4);
    expect(result?.city).toBe("Sacramento");
    expect(result?.source).toBe("ip");
    expect(result?.approximate).toBe(true);
  });

  it("returns null when no cookie, edge header, or public IP lookup resolves", async () => {
    mockCookies.clear();
    mockHeaders.clear();
    mockIpLocation = null;

    const result = await resolveServerLocation({
      searchParams: {},
      defaultRadius: 5000,
    });

    expect(result).toBeNull();
  });

  it("falls back to Cloudflare edge headers if cookie is absent", async () => {
    mockCookies.clear();
    mockHeaders.clear();
    mockHeaders.set("cf-iplatitude", "38.5816");
    mockHeaders.set("cf-iplongitude", "-121.4944");
    mockHeaders.set("cf-ipcity", "Sacramento");
    mockHeaders.set("cf-ipcountry", "US");

    const result = await resolveServerLocation({
      searchParams: {},
      defaultRadius: 5000,
    });

    expect(result).not.toBeNull();
    expect(result?.lat).toBeCloseTo(38.5816, 4);
    expect(result?.lng).toBeCloseTo(-121.4944, 4);
    expect(result?.city).toBe("Sacramento");
    expect(result?.country).toBe("US");
    expect(result?.source).toBe("ip");
    expect(result?.approximate).toBe(true);
  });

  it("falls back to Vercel edge headers if cookie is absent", async () => {
    mockCookies.clear();
    mockHeaders.clear();
    mockHeaders.set("x-vercel-ip-latitude", "38.5816");
    mockHeaders.set("x-vercel-ip-longitude", "-121.4944");
    mockHeaders.set("x-vercel-ip-city", "Sacramento");
    mockHeaders.set("x-vercel-ip-country", "US");

    const result = await resolveServerLocation({
      searchParams: {},
      defaultRadius: 5000,
    });

    expect(result).not.toBeNull();
    expect(result?.lat).toBeCloseTo(38.5816, 4);
    expect(result?.lng).toBeCloseTo(-121.4944, 4);
    expect(result?.city).toBe("Sacramento");
    expect(result?.country).toBe("US");
  });

  it("allows search radius up to 160,000m (100 miles) in URL parameters", async () => {
    mockCookies.clear();
    mockHeaders.clear();

    const result = await resolveServerLocation({
      searchParams: { lat: "38.5816", lng: "-121.4944", radius: "64374" },
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(64374);
  });

  it("resolves default radius to 40 miles (64,374m) for US location when defaultRadius is omitted", async () => {
    mockCookies.clear();
    mockHeaders.clear();
    mockHeaders.set("cf-iplatitude", "38.5816");
    mockHeaders.set("cf-iplongitude", "-121.4944");
    mockHeaders.set("cf-ipcity", "Sacramento");
    mockHeaders.set("cf-ipcountry", "US");

    const result = await resolveServerLocation({
      searchParams: {},
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(64374);
  });

  it("resolves default radius to 40 km (40,000m) for Germany location when defaultRadius is omitted", async () => {
    mockCookies.clear();
    mockHeaders.clear();
    mockHeaders.set("cf-iplatitude", "48.1351");
    mockHeaders.set("cf-iplongitude", "11.5820");
    mockHeaders.set("cf-ipcity", "Munich");
    mockHeaders.set("cf-ipcountry", "DE");

    const result = await resolveServerLocation({
      searchParams: {},
    });

    expect(result).not.toBeNull();
    expect(result?.radius).toBe(40000);
  });
});
