import { beforeEach, describe, expect, it } from "bun:test";
import { clearGeoCacheForTesting, isPrivateOrLoopbackIp, resolvePublicIpLocation } from "@/lib/location/ip-geolocator";

describe("ip-geolocator", () => {
  beforeEach(() => {
    clearGeoCacheForTesting();
  });

  describe("isPrivateOrLoopbackIp", () => {
    it("identifies null and empty inputs as private/loopback", () => {
      expect(isPrivateOrLoopbackIp(null)).toBe(true);
      expect(isPrivateOrLoopbackIp(undefined)).toBe(true);
      expect(isPrivateOrLoopbackIp("")).toBe(true);
    });

    it("identifies loopback addresses", () => {
      expect(isPrivateOrLoopbackIp("127.0.0.1")).toBe(true);
      expect(isPrivateOrLoopbackIp("::1")).toBe(true);
      expect(isPrivateOrLoopbackIp("localhost")).toBe(true);
      expect(isPrivateOrLoopbackIp("::ffff:127.0.0.1")).toBe(true);
    });

    it("identifies private IPv4 ranges", () => {
      expect(isPrivateOrLoopbackIp("10.0.0.1")).toBe(true);
      expect(isPrivateOrLoopbackIp("10.255.255.255")).toBe(true);
      expect(isPrivateOrLoopbackIp("192.168.1.1")).toBe(true);
      expect(isPrivateOrLoopbackIp("172.16.0.1")).toBe(true);
      expect(isPrivateOrLoopbackIp("172.31.255.255")).toBe(true);
      expect(isPrivateOrLoopbackIp("169.254.1.1")).toBe(true);
    });

    it("identifies public IPv4 addresses", () => {
      expect(isPrivateOrLoopbackIp("73.2.14.20")).toBe(false);
      expect(isPrivateOrLoopbackIp("8.8.8.8")).toBe(false);
      expect(isPrivateOrLoopbackIp("1.1.1.1")).toBe(false);
      expect(isPrivateOrLoopbackIp("172.32.0.1")).toBe(false);
    });
  });

  describe("resolvePublicIpLocation", () => {
    it("resolves a public IP and reuses the cache", async () => {
      let calls = 0;
      const lookup = async (url: string) => {
        calls += 1;
        expect(url).toBe("https://ipwho.is/8.8.8.8");
        return Response.json({
          success: true,
          latitude: 37.7749,
          longitude: -122.4194,
          city: "San Francisco",
          country_code: "US",
        });
      };

      const location = await resolvePublicIpLocation("8.8.8.8", lookup);
      expect(location).toEqual({
        latitude: 37.7749,
        longitude: -122.4194,
        city: "San Francisco",
        country: "US",
        source: "ip",
        approximate: true,
      });

      const cached = await resolvePublicIpLocation("8.8.8.8", async () => {
        throw new Error("the cache must avoid a second lookup");
      });
      expect(cached).toEqual(location);
      expect(calls).toBe(1);
    });

    it("looks up the caller's outbound IP for loopback and private addresses", async () => {
      const location = await resolvePublicIpLocation("127.0.0.1", async (url) => {
        expect(url).toBe("https://ipwho.is/");
        return Response.json({ success: true, latitude: 38.58, longitude: -121.49, country_code: "US" });
      });
      expect(location?.latitude).toBe(38.58);
      expect(location?.source).toBe("ip");
    });

    it("rejects invalid coordinates", async () => {
      const location = await resolvePublicIpLocation("8.8.8.8", async () =>
        Response.json({ success: true, latitude: 999, longitude: 0, country_code: "US" }),
      );
      expect(location).toBeNull();
    });

    it("returns null on a non-2xx response", async () => {
      const location = await resolvePublicIpLocation(
        "8.8.8.8",
        async () => new Response("bad gateway", { status: 502 }),
      );
      expect(location).toBeNull();
    });

    it("returns null when the lookup throws or reports failure", async () => {
      const failed = await resolvePublicIpLocation("8.8.8.8", async () => {
        throw new Error("timeout");
      });
      expect(failed).toBeNull();

      const refused = await resolvePublicIpLocation("1.1.1.1", async () => Response.json({ success: false }));
      expect(refused).toBeNull();
    });
  });
});
