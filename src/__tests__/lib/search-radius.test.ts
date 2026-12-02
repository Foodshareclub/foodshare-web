import { describe, expect, test } from "bun:test";
import {
  DB_DEFAULT_KM_METERS,
  DB_DEFAULT_MILES_METERS,
  formatSearchRadius,
  MAX_RADIUS_METERS,
  MIN_RADIUS_METERS,
  parseRadiusMeters,
  parseRadiusWithFallback,
  resolveClientRadiusMeters,
  resolveServerRadius,
} from "@/lib/location/search-radius";

describe("search radius policy", () => {
  test("formats the regional default in the resolved country's unit", () => {
    expect(DB_DEFAULT_MILES_METERS).toBe(64374);
    expect(DB_DEFAULT_KM_METERS).toBe(40000);
    expect(formatSearchRadius(DB_DEFAULT_MILES_METERS, { country: "US" })).toBe("40 miles");
    expect(formatSearchRadius(DB_DEFAULT_MILES_METERS, { country: "gb" })).toBe("40 miles");
    expect(formatSearchRadius(DB_DEFAULT_KM_METERS, { country: "DE" })).toBe("40 km");
    expect(formatSearchRadius(DB_DEFAULT_KM_METERS, { country: "JP" })).toBe("40 km");
  });

  test("preserves an explicit or profile radius exactly", () => {
    expect(formatSearchRadius(25000, { country: "DE" })).toBe("25 km");
    expect(formatSearchRadius(32187, { country: "US" })).toBe("20 miles");
    expect(formatSearchRadius(5000, { country: "US" })).toBe("3.1 miles");
    expect(formatSearchRadius(12345, { country: "DE" })).toBe("12.3 km");
  });

  test("only re-derives a regional default when the client resolves another country", () => {
    expect(resolveClientRadiusMeters({ source: "default", fallbackMeters: 40000 })).toBe(40000);
    expect(
      resolveClientRadiusMeters({
        country: "US",
        source: "default",
        fallbackMeters: 40000,
      }),
    ).toBe(DB_DEFAULT_MILES_METERS);
    expect(
      resolveClientRadiusMeters({
        country: "DE",
        source: "default",
        fallbackMeters: 40000,
      }),
    ).toBe(DB_DEFAULT_KM_METERS);
    // Same country as SSR: the server-provided radius stays authoritative
    // (it can come from the database or a profile, not just constants).
    expect(
      resolveClientRadiusMeters({
        country: "US",
        source: "default",
        fallbackMeters: 63000,
        initialCountry: "US",
      }),
    ).toBe(63000);
    // Explicit URL radius and saved profile radius are never replaced.
    expect(
      resolveClientRadiusMeters({
        country: "US",
        source: "explicit",
        fallbackMeters: 25000,
      }),
    ).toBe(25000);
    expect(
      resolveClientRadiusMeters({
        country: "US",
        source: "profile",
        fallbackMeters: 5000,
      }),
    ).toBe(5000);
  });

  test("resolves the server tab radius and preserves its source", () => {
    expect(
      resolveServerRadius({
        explicitRadiusMeters: 25000,
        profileRadiusMeters: 5000,
        locationRadiusMeters: 40000,
        dbRadiusMeters: 64374,
      }),
    ).toEqual({ radiusMeters: 25000, source: "explicit" });
    expect(
      resolveServerRadius({
        explicitRadiusMeters: null,
        profileRadiusMeters: 5000,
        locationRadiusMeters: 40000,
        dbRadiusMeters: 64374,
      }),
    ).toEqual({ radiusMeters: 5000, source: "profile" });
    expect(
      resolveServerRadius({
        explicitRadiusMeters: null,
        locationRadiusMeters: 40000,
        dbRadiusMeters: 64374,
      }),
    ).toEqual({ radiusMeters: 40000, source: "default" });
    expect(
      resolveServerRadius({
        explicitRadiusMeters: null,
        dbRadiusMeters: 64374,
      }),
    ).toEqual({ radiusMeters: 64374, source: "default" });
  });

  test("uses one parser and clamp contract for every caller", () => {
    expect(MIN_RADIUS_METERS).toBe(100);
    expect(MAX_RADIUS_METERS).toBe(160000);
    expect(parseRadiusMeters(null)).toBeNull();
    expect(parseRadiusMeters("")).toBeNull();
    expect(parseRadiusMeters("not-a-number")).toBeNull();
    expect(parseRadiusMeters("25000")).toBe(25000);
    expect(parseRadiusMeters("1e3")).toBe(1000);
    expect(parseRadiusMeters("100000")).toBe(100000);
    expect(parseRadiusMeters("100000.5")).toBe(100000.5);
    expect(parseRadiusMeters("50")).toBe(100);
    expect(parseRadiusMeters("999999")).toBe(160000);
    expect(parseRadiusWithFallback("invalid")).toBe(5000);
    expect(parseRadiusWithFallback("100000", 5000)).toBe(100000);
  });
});
