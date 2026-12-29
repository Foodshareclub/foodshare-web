/**
 * Address geocoding coordinate parsing.
 *
 * Nominatim returns coordinates as strings. Zero is a valid coordinate: the
 * equator and the prime meridian are real places. These tests pin that a
 * zero latitude or longitude is accepted and that non-numeric, non-finite,
 * and out-of-range values are rejected.
 */

import { assertEquals } from "@std/assert";
import { parseLatLon } from "../_shared/geocoding.ts";

Deno.test("geocoding accepts zero as a valid coordinate", () => {
  assertEquals(parseLatLon("0", "0"), { latitude: 0, longitude: 0 });
  assertEquals(parseLatLon("0", "-78.4678"), { latitude: 0, longitude: -78.4678 });
  assertEquals(parseLatLon("51.4769", "0"), { latitude: 51.4769, longitude: 0 });
});

Deno.test("geocoding accepts the coordinate bounds", () => {
  assertEquals(parseLatLon("90", "180"), { latitude: 90, longitude: 180 });
  assertEquals(parseLatLon("-90", "-180"), { latitude: -90, longitude: -180 });
  assertEquals(parseLatLon("40.7128", "-74.006"), { latitude: 40.7128, longitude: -74.006 });
});

Deno.test("geocoding rejects out-of-range coordinates", () => {
  assertEquals(parseLatLon("90.0001", "0"), null);
  assertEquals(parseLatLon("-90.0001", "0"), null);
  assertEquals(parseLatLon("0", "180.0001"), null);
  assertEquals(parseLatLon("0", "-180.0001"), null);
});

Deno.test("geocoding rejects non-numeric and non-finite coordinates", () => {
  assertEquals(parseLatLon("", "0"), null);
  assertEquals(parseLatLon("abc", "0"), null);
  assertEquals(parseLatLon("0", "abc"), null);
  assertEquals(parseLatLon("NaN", "0"), null);
  assertEquals(parseLatLon("Infinity", "0"), null);
  assertEquals(parseLatLon("0", "-Infinity"), null);
});
