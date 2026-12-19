import { afterEach, describe, expect, it } from "bun:test";
import { geocodeAddress } from "@/lib/location/geocode";

describe("geocodeAddress", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("returns null for empty or whitespace addresses without calling fetch", async () => {
    let called = false;
    globalThis.fetch = (async () => {
      called = true;
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;

    expect(await geocodeAddress("")).toBeNull();
    expect(await geocodeAddress("   ")).toBeNull();
    expect(called).toBe(false);
  });

  it("parses valid WGS84 coordinates from Nominatim JSON", async () => {
    globalThis.fetch = (async (url: string | URL | Request) => {
      expect(String(url)).toContain("q=Sacramento%2C+CA");
      return new Response(JSON.stringify([{ lat: "38.5815719", lon: "-121.4943996" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const coords = await geocodeAddress("Sacramento, CA");
    expect(coords).toEqual({ latitude: 38.5815719, longitude: -121.4943996 });
  });

  it("returns null on out-of-range coordinates or empty results", async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify([{ lat: "95.0", lon: "-121.4" }]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
    expect(await geocodeAddress("Invalid Place")).toBeNull();

    globalThis.fetch = (async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;
    expect(await geocodeAddress("Nowhere")).toBeNull();
  });

  it("returns null gracefully when HTTP fails or fetch throws", async () => {
    globalThis.fetch = (async () => new Response("error", { status: 503 })) as unknown as typeof fetch;
    expect(await geocodeAddress("Sacramento")).toBeNull();

    globalThis.fetch = (async () => {
      throw new Error("network down");
    }) as unknown as typeof fetch;
    expect(await geocodeAddress("Sacramento")).toBeNull();
  });
});
