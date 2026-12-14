/**
 * Signup geolocation provider.
 *
 * The lookup must use HTTPS: the client IP and the returned location are
 * personal data. These tests pin the transport and the two response shapes the
 * provider is allowed to return, including the equator/prime-meridian case
 * where zero is a valid coordinate.
 */

import { assert, assertEquals } from "@std/assert";
import { getLocationFromIP, ipApiCircuitBreaker } from "../api-v1-geocoding/lib/geocoding.ts";

function stubFetch(payload: unknown, seen: string[]): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    seen.push(input instanceof Request ? input.url : String(input));
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function resetCircuit(): void {
  ipApiCircuitBreaker.state = "closed";
  ipApiCircuitBreaker.failures = 0;
}

Deno.test("signup geolocation uses HTTPS and reads the ipwho.is shape", async () => {
  resetCircuit();
  const seen: string[] = [];
  const restore = stubFetch({
    success: true,
    latitude: 51.5,
    longitude: -0.1,
    city: "London",
    region: "England",
    country: "United Kingdom",
    country_code: "GB",
  }, seen);

  try {
    const location = await getLocationFromIP("8.8.8.8", "test-request");
    assert(location);
    assertEquals(location.latitude, 51.5);
    assertEquals(location.longitude, -0.1);
    assertEquals(location.city, "London");
    assertEquals(location.region, "England");
    assertEquals(location.countryCode, "GB");
    assert(seen[0].startsWith("https://"));
  } finally {
    restore();
  }
});

Deno.test("signup geolocation accepts zero as a coordinate", async () => {
  resetCircuit();
  const seen: string[] = [];
  const restore = stubFetch({
    success: true,
    latitude: 0,
    longitude: 0,
    country_code: "EC",
  }, seen);

  try {
    const location = await getLocationFromIP("8.8.8.8", "test-request");
    assert(location);
    assertEquals(location.latitude, 0);
    assertEquals(location.longitude, 0);
  } finally {
    restore();
  }
});
