/**
 * Geocoding Bounds Property Tests
 *
 * Route note (recorded on kanban t_f8f09bf7): the card's named target,
 * parseLatLon in supabase/functions/_shared/geocoding.ts, does not exist in
 * the web tree — the vendored copy of geocoding.ts was synced without it
 * (it lives only in foodshare-backend and is exercised by the Deno test
 * supabase/functions/__tests__/geocoding-coordinates.test.ts). The card
 * sanctions "the web-side equivalent", which is the pair of bounds gates web
 * code actually uses:
 *
 *   1. isValidCoordinates + the location-cookie round-trip
 *      (src/lib/location/approximate-location.ts)
 *   2. parsePostGISPoint(createPostGISPoint(lat, lng))
 *      (src/utils/postgis.ts)
 *
 * Properties:
 *  1. isValidCoordinates accepts exactly the finite in-range box
 *     [-90,90] x [-180,180] and rejects everything outside it (including
 *     NaN/±Infinity, which the box comparisons alone would not exclude).
 *  2. Boundary pins: ±90/±180 exactly are accepted; one epsilon past is not.
 *  3. Cookie round-trip: serialize → parse returns the coordinates rounded
 *     to 6 decimals for valid, non-legacy locations, and returns null for
 *     out-of-range or legacy-hardcoded (Berlin fallback) coordinates.
 *  4. PostGIS WKT round-trip: parse(create(lat, lng)) returns the same
 *     coordinates for valid ones, and null for out-of-range, NaN, or the
 *     (0,0) default the parser deliberately filters.
 *
 * Shrunk counterexamples found by these properties are stored under
 * src/__tests__/fixtures/counterexamples/ and replayed by
 * counterexamples.replay.test.ts.
 */

import { describe, expect, it } from "bun:test";

import * as fc from "fast-check";
import {
  isLegacyHardcodedCoordinates,
  isValidCoordinates,
  parseLocationCookie,
  serializeLocationCookie,
  type ApproximateLocation,
} from "@/lib/location/approximate-location";
import { createPostGISPoint, parsePostGISPoint } from "@/utils/postgis";

// -0 is filtered out: String(-0) === "0", so the WKT/JSON round-trips would
// compare 0 against -0 (Object.is distinguishes them) and fail on a value
// that is semantically identical for every bounds gate here.
const latArbitrary = fc
  .double({
    min: -90,
    max: 90,
    noNaN: true,
    noDefaultInfinity: true,
  })
  .filter((v) => !Object.is(v, -0));
const lngArbitrary = fc
  .double({
    min: -180,
    max: 180,
    noNaN: true,
    noDefaultInfinity: true,
  })
  .filter((v) => !Object.is(v, -0));

// A coordinate outside the valid box, with the offending component named.
const outOfRangeArbitrary = fc.oneof(
  fc
    .double({ min: 90, max: 1000, noNaN: true, noDefaultInfinity: true })
    .filter((v) => v > 90)
    .map((lat) => ({ lat, lng: 0, kind: "lat-high" as const })),
  fc
    .double({ min: -1000, max: -90, noNaN: true, noDefaultInfinity: true })
    .filter((v) => v < -90)
    .map((lat) => ({ lat, lng: 0, kind: "lat-low" as const })),
  fc
    .double({ min: 180, max: 1000, noNaN: true, noDefaultInfinity: true })
    .filter((v) => v > 180)
    .map((lng) => ({ lat: 0, lng, kind: "lng-high" as const })),
  fc
    .double({ min: -1000, max: -180, noNaN: true, noDefaultInfinity: true })
    .filter((v) => v < -180)
    .map((lng) => ({ lat: 0, lng, kind: "lng-low" as const })),
);

const locationArbitrary = (lat: fc.Arbitrary<number>, lng: fc.Arbitrary<number>) =>
  fc.record({
    latitude: lat,
    longitude: lng,
    source: fc.constantFrom("gps", "ip", "manual", "cookie") as fc.Arbitrary<ApproximateLocation["source"]>,
    approximate: fc.boolean(),
  });

describe("geocoding bounds properties", () => {
  /**
   * Property 1: isValidCoordinates is exactly the finite in-range box.
   */
  it("Property 1: accepts exactly the finite [-90,90] x [-180,180] box", () => {
    fc.assert(
      fc.property(latArbitrary, lngArbitrary, (lat, lng) => {
        expect(isValidCoordinates(lat, lng)).toBe(true);
      }),
      { numRuns: 200 },
    );

    fc.assert(
      fc.property(outOfRangeArbitrary, ({ lat, lng }) => {
        expect(isValidCoordinates(lat, lng)).toBe(false);
      }),
      { numRuns: 200 },
    );

    // Non-finite values are rejected even though they sit "inside" the
    // comparisons' reach: NaN fails every comparison, ±Infinity fails the
    // range bounds — pin both halves explicitly.
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(isValidCoordinates(bad, 0)).toBe(false);
      expect(isValidCoordinates(0, bad)).toBe(false);
    }
  });

  /**
   * Property 2: exact boundary values are accepted; one unit of precision
   * past each bound is rejected.
   */
  it("Property 2: boundary pins at ±90 / ±180", () => {
    const corners: Array<[number, number]> = [
      [-90, -180],
      [-90, 180],
      [90, -180],
      [90, 180],
      [0, 0],
    ];
    for (const [lat, lng] of corners) {
      expect(isValidCoordinates(lat, lng)).toBe(true);
    }

    const eps = 1e-9;
    fc.assert(
      fc.property(
        fc.constantFrom(
          { lat: 90 + eps, lng: 0 },
          { lat: -(90 + eps), lng: 0 },
          { lat: 0, lng: 180 + eps },
          { lat: 0, lng: -(180 + eps) },
        ),
        ({ lat, lng }) => {
          expect(isValidCoordinates(lat, lng)).toBe(false);
        },
      ),
      { numRuns: 8 },
    );
  });

  /**
   * Property 3: the location-cookie round-trip. Valid, non-legacy locations
   * survive serialize → parse with coordinates rounded to 6 decimals and
   * source/approximate preserved; out-of-range and legacy-hardcoded
   * coordinates are discarded (null).
   */
  it("Property 3: cookie round-trip preserves valid coordinates, discards invalid ones", () => {
    fc.assert(
      fc.property(
        locationArbitrary(latArbitrary, lngArbitrary),
        fc.option(fc.string({ minLength: 1, maxLength: 30 }), {
          nil: undefined,
        }),
        (loc, city) => {
          fc.pre(!isLegacyHardcodedCoordinates(loc.latitude, loc.longitude));
          const full: ApproximateLocation = {
            ...loc,
            city,
            country: undefined,
          };
          const parsed = parseLocationCookie(serializeLocationCookie(full));
          expect(parsed).not.toBeNull();
          // JSON has no negative zero: serializeLocationCookie computes
          // Number(lat.toFixed(6)) (which can be -0, e.g. for -5e-324) and
          // JSON.stringify collapses it to 0. The round-trip therefore maps
          // -0 -> 0; both are valid coordinates for every gate downstream.
          const roundTripped = (v: number) => (Object.is(v, -0) ? 0 : v);
          expect(parsed?.latitude).toBe(roundTripped(Number(loc.latitude.toFixed(6))));
          expect(parsed?.longitude).toBe(roundTripped(Number(loc.longitude.toFixed(6))));
          expect(parsed?.source).toBe(loc.source === "cookie" ? "cookie" : loc.source);
          expect(parsed?.approximate).toBe(loc.approximate);
          expect(parsed?.city).toBe(city);
        },
      ),
      { numRuns: 200 },
    );

    // Out-of-range coordinates are rejected by the cookie path — with one
    // documented wrinkle found by this property's own counterexample
    // (seed 1432775551, lat -90.00000000000001): serializeLocationCookie
    // rounds to 6 decimals, so a coordinate just past the bound can snap
    // back INTO range and survive as the rounded value. The contract is
    // therefore "reject what is still out of range after rounding".
    fc.assert(
      fc.property(outOfRangeArbitrary, ({ lat, lng }) => {
        const roundedLat = Number(lat.toFixed(6));
        const roundedLng = Number(lng.toFixed(6));
        const cookie = serializeLocationCookie({
          latitude: lat,
          longitude: lng,
          source: "gps",
          approximate: true,
        });
        const parsed = parseLocationCookie(cookie);
        if (isValidCoordinates(roundedLat, roundedLng) && !isLegacyHardcodedCoordinates(roundedLat, roundedLng)) {
          // Snapped back into range by the 6-decimal rounding.
          expect(parsed?.latitude).toBe(Object.is(roundedLat, -0) ? 0 : roundedLat);
          expect(parsed?.longitude).toBe(Object.is(roundedLng, -0) ? 0 : roundedLng);
        } else {
          expect(parsed).toBeNull();
        }
      }),
      { numRuns: 100 },
    );

    // The legacy Berlin fallback is unconditionally discarded on read.
    const legacy = serializeLocationCookie({
      latitude: 52.52,
      longitude: 13.405,
      source: "ip",
      approximate: true,
    });
    expect(parseLocationCookie(legacy)).toBeNull();
  });

  /**
   * Property 4: the PostGIS WKT round-trip. parse(create(lat, lng)) returns
   * the same coordinates for valid ones; out-of-range, NaN, and the (0,0)
   * default parse to null.
   */
  it("Property 4: PostGIS WKT round-trip preserves valid coordinates", () => {
    fc.assert(
      fc.property(latArbitrary, lngArbitrary, (lat, lng) => {
        fc.pre(!(lat === 0 && lng === 0)); // parser filters the (0,0) default
        const point = parsePostGISPoint(createPostGISPoint(lat, lng));
        expect(point).not.toBeNull();
        expect(point?.latitude).toBe(lat);
        expect(point?.longitude).toBe(lng);
      }),
      { numRuns: 200 },
    );

    fc.assert(
      fc.property(outOfRangeArbitrary, ({ lat, lng }) => {
        expect(parsePostGISPoint(createPostGISPoint(lat, lng))).toBeNull();
      }),
      { numRuns: 100 },
    );

    expect(parsePostGISPoint(createPostGISPoint(0, 0))).toBeNull();
    expect(parsePostGISPoint(createPostGISPoint(Number.NaN, 0))).toBeNull();
    expect(parsePostGISPoint(createPostGISPoint(0, Number.POSITIVE_INFINITY))).toBeNull();
  });
});
