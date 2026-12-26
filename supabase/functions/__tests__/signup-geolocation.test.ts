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

function stubFetchResponses(
  responses: Array<{ status?: number; payload: unknown }>,
  seen: string[],
): () => void {
  const original = globalThis.fetch;
  let index = 0;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    seen.push(input instanceof Request ? input.url : String(input));
    const next = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return Promise.resolve(
      new Response(JSON.stringify(next.payload), {
        status: next.status ?? 200,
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

Deno.test("signup geolocation looks up a public IPv6 literal", async () => {
  resetCircuit();
  const seen: string[] = [];
  const restore = stubFetch({
    success: true,
    latitude: 37.386,
    longitude: -122.0838,
    city: "Mountain View",
    country: "United States",
    country_code: "US",
  }, seen);

  try {
    const location = await getLocationFromIP("2001:4860:4860::8888", "ipv6");
    assert(location);
    assertEquals(seen.length, 1);
    assert(seen[0].startsWith("https://ipwho.is/2001:4860:4860::8888"));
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

Deno.test("signup geolocation fails over to the second HTTPS provider", async () => {
  resetCircuit();
  const seen: string[] = [];
  const restore = stubFetchResponses([
    { status: 503, payload: { success: false } },
    {
      status: 200,
      payload: {
        city: "Mountain View",
        region: "California",
        country_name: "United States",
        country_code: "US",
        latitude: 37.386,
        longitude: -122.0838,
        error: false,
      },
    },
  ], seen);

  try {
    const location = await getLocationFromIP("8.8.8.8", "test-fallback");
    assert(location);
    assertEquals(location.city, "Mountain View");
    assertEquals(location.region, "California");
    assertEquals(location.country, "United States");
    assertEquals(location.countryCode, "US");
    assertEquals(location.latitude, 37.386);
    assertEquals(location.longitude, -122.0838);
    assertEquals(seen.length, 2);
    assert(seen[0].startsWith("https://ipwho.is/8.8.8.8"));
    assert(seen[1].startsWith("https://ipapi.co/8.8.8.8/json/"));
    assertEquals(ipApiCircuitBreaker.failures, 0);
  } finally {
    restore();
  }
});

Deno.test("signup geolocation fails over when the primary response body stalls", async () => {
  resetCircuit();
  const seen: string[] = [];
  const original = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    seen.push(input instanceof Request ? input.url : String(input));
    calls += 1;
    if (calls === 1) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => new Promise<never>(() => {}),
      } as unknown as Response);
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({
          latitude: 37.386,
          longitude: -122.0838,
          city: "Mountain View",
          country_name: "United States",
          country_code: "US",
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );
  }) as typeof fetch;

  try {
    const started = Date.now();
    const location = await getLocationFromIP("8.8.8.8", "test-stall");
    assert(location);
    assertEquals(location.city, "Mountain View");
    assertEquals(seen.length, 2);
    assert(seen[1].startsWith("https://ipapi.co/8.8.8.8/json/"));
    assert(Date.now() - started < 2500);
  } finally {
    globalThis.fetch = original;
  }
});

Deno.test("signup geolocation counts one breaker failure after all providers fail", async () => {
  resetCircuit();
  const seen: string[] = [];
  const restore = stubFetchResponses([
    {
      status: 200,
      payload: { success: false, status: "fail", message: "reserved range" },
    },
    { status: 200, payload: { error: true, reason: "RateLimited" } },
  ], seen);

  try {
    assertEquals(await getLocationFromIP("8.8.8.8", "test-fail"), null);
    assertEquals(seen.length, 2);
    assert(seen[0].startsWith("https://"));
    assert(seen[1].startsWith("https://"));
    assertEquals(ipApiCircuitBreaker.failures, 1);
    assertEquals(ipApiCircuitBreaker.state, "closed");
  } finally {
    restore();
  }
});
