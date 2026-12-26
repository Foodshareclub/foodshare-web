/**
 * Property tests for geocoding coordinate bounds and location cookie handling.
 */

import { describe, it } from "bun:test";
import * as fc from "fast-check";
import { assertProperty } from "@/lib/testing/property";
import {
  isLegacyHardcodedCoordinates,
  isValidCoordinates,
  LOCATION_COOKIE_NAME,
  parseLocationCookie,
  resolveApproximateLocationFromHeaders,
  serializeLocationCookie,
  type LocationSource,
} from "../approximate-location";

const finiteDouble = fc.double({ noNaN: true, noDefaultInfinity: true });
const inRangeLatitude = fc.double({ min: -90, max: 90, noNaN: true, noDefaultInfinity: true });
const inRangeLongitude = fc.double({ min: -180, max: 180, noNaN: true, noDefaultInfinity: true });

/** Coordinates that are valid and not the retired Berlin fallback. */
const roundTripLatitude = fc.oneof(
  fc.double({ min: -80, max: 50, noNaN: true, noDefaultInfinity: true }),
  fc.double({ min: 55, max: 80, noNaN: true, noDefaultInfinity: true }),
);
const roundTripLongitude = fc.double({ min: -170, max: 170, noNaN: true, noDefaultInfinity: true });

function headersFrom(map: Record<string, string>): { get(name: string): string | null } {
  return { get: (name) => map[name] ?? null };
}

describe("geocoding bounds properties", () => {
  it("isValidCoordinates accepts every finite in-range pair", async () => {
    await assertProperty(
      fc.property(inRangeLatitude, inRangeLongitude, (lat, lng) => isValidCoordinates(lat, lng)),
      { name: "geocoding:in-range-valid" },
    );
  });

  it("isValidCoordinates matches the inclusive range predicate for finite numbers", async () => {
    await assertProperty(
      fc.property(finiteDouble, finiteDouble, (lat, lng) => {
        const expected = lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
        return isValidCoordinates(lat, lng) === expected;
      }),
      { name: "geocoding:range-predicate" },
    );
  });

  it("isValidCoordinates rejects out-of-range and non-finite coordinates", async () => {
    await assertProperty(
      fc.property(
        fc.oneof(
          fc.double({ min: -1000, max: -90.0001, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 90.0001, max: 1000, noNaN: true, noDefaultInfinity: true }),
        ),
        inRangeLongitude,
        (lat, lng) => !isValidCoordinates(lat, lng),
      ),
      { name: "geocoding:lat-out-of-range" },
    );

    await assertProperty(
      fc.property(
        inRangeLatitude,
        fc.oneof(
          fc.double({ min: -2000, max: -180.0001, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 180.0001, max: 2000, noNaN: true, noDefaultInfinity: true }),
        ),
        (lat, lng) => !isValidCoordinates(lat, lng),
      ),
      { name: "geocoding:lng-out-of-range" },
    );

    await assertProperty(
      fc.property(
        inRangeLatitude,
        inRangeLongitude,
        fc.constantFrom(Number.NaN, Infinity, -Infinity),
        (lat, lng, bad) => {
          return (
            !isValidCoordinates(lat, bad) &&
            !isValidCoordinates(bad, lng) &&
            !isValidCoordinates(Number.NaN, Number.NaN)
          );
        },
      ),
      { name: "geocoding:non-finite-rejected" },
    );
  });

  it("resolves edge headers into in-range coordinates", async () => {
    const provider = fc.constantFrom("cloudflare", "vercel");
    const roundedLat = inRangeLatitude.map((lat) => lat.toFixed(6));
    const roundedLng = inRangeLongitude.map((lng) => lng.toFixed(6));

    await assertProperty(
      fc.property(provider, roundedLat, roundedLng, (source, lat, lng) => {
        const headers =
          source === "cloudflare"
            ? headersFrom({ "cf-iplatitude": lat, "cf-iplongitude": lng })
            : headersFrom({ "x-vercel-ip-latitude": lat, "x-vercel-ip-longitude": lng });

        const resolved = resolveApproximateLocationFromHeaders(headers);
        return (
          resolved !== null &&
          resolved.source === "ip" &&
          resolved.approximate === true &&
          isValidCoordinates(resolved.latitude, resolved.longitude) &&
          resolved.latitude === Number(lat) &&
          resolved.longitude === Number(lng)
        );
      }),
      { name: "geocoding:edge-headers-in-range" },
    );
  });

  it("returns null for missing or out-of-range edge headers", async () => {
    await assertProperty(
      fc.property(
        fc.oneof(
          fc.double({ min: -1000, max: -90.0001, noNaN: true, noDefaultInfinity: true }),
          fc.double({ min: 90.0001, max: 1000, noNaN: true, noDefaultInfinity: true }),
        ),
        inRangeLongitude,
        (lat, lng) => {
          const headers = headersFrom({ "cf-iplatitude": String(lat), "cf-iplongitude": String(lng) });
          return resolveApproximateLocationFromHeaders(headers) === null;
        },
      ),
      { name: "geocoding:out-of-range-header-null" },
    );

    await assertProperty(
      fc.property(fc.constant(null), () => resolveApproximateLocationFromHeaders(headersFrom({})) === null),
      { name: "geocoding:absent-headers-null" },
    );
  });

  it("serializes and parses valid locations without losing bounds", async () => {
    const source = fc.constantFrom<LocationSource>("gps", "ip", "manual");
    await assertProperty(
      fc.property(roundTripLatitude, roundTripLongitude, source, (lat, lng, from) => {
        const cookie = serializeLocationCookie({
          latitude: lat,
          longitude: lng,
          source: from,
          approximate: true,
        });
        const parsed = parseLocationCookie(cookie);
        return (
          parsed !== null &&
          parsed.latitude === Number(lat.toFixed(6)) &&
          parsed.longitude === Number(lng.toFixed(6)) &&
          parsed.source === from &&
          parsed.approximate === true &&
          isValidCoordinates(parsed.latitude, parsed.longitude)
        );
      }),
      { name: "geocoding:cookie-roundtrip" },
    );
  });

  it("never returns a legacy fallback or out-of-range coordinate from any cookie", async () => {
    await assertProperty(
      fc.property(fc.string({ maxLength: 200 }), (cookie) => {
        const parsed = parseLocationCookie(cookie);
        if (parsed === null) return true;
        return (
          isValidCoordinates(parsed.latitude, parsed.longitude) &&
          !isLegacyHardcodedCoordinates(parsed.latitude, parsed.longitude) &&
          parsed.city !== "Berlin"
        );
      }),
      { name: "geocoding:parse-never-invalid" },
    );

    await assertProperty(
      fc.property(finiteDouble, finiteDouble, (lat, lng) => {
        const cookie = serializeLocationCookie({
          latitude: lat,
          longitude: lng,
          source: "manual",
          approximate: true,
        });
        const parsed = parseLocationCookie(cookie);
        const valid = isValidCoordinates(lat, lng) && !isLegacyHardcodedCoordinates(lat, lng);
        return valid ? parsed !== null : parsed === null;
      }),
      { name: "geocoding:parse-bounds-and-legacy" },
    );
  });

  it("keeps the cookie name stable", () => {
    return assertProperty(
      fc.property(fc.constant(LOCATION_COOKIE_NAME), (name) => name === "user-location"),
      { name: "geocoding:cookie-name" },
    );
  });
});
