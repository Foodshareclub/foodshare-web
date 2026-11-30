/**
 * Signup Client Metadata Tests
 * Unit tests for the device/IP metadata attached at signup.
 */

import { describe, expect, it } from "bun:test";
import { buildSignupClientMetadata, resolveClientIp } from "@/lib/auth/signup-client";

const headers = (values: Record<string, string>) => new Map(Object.entries(values));

describe("signup client metadata", () => {
  it("prefers edge-set IP headers over forwarded chains", () => {
    expect(
      resolveClientIp(
        headers({
          "cf-connecting-ip": "203.0.113.10",
          "x-real-ip": "198.51.100.7",
          "x-forwarded-for": "1.2.3.4, 198.51.100.7",
        }),
      ),
    ).toBe("203.0.113.10");
    expect(resolveClientIp(headers({ "x-real-ip": "203.0.113.10" }))).toBe("203.0.113.10");
  });

  it("takes the nearest valid forwarded hop, not the caller's first entry", () => {
    expect(
      resolveClientIp(
        headers({
          "x-forwarded-for": "198.51.100.99, 198.51.100.7, 203.0.113.10",
        }),
      ),
    ).toBe("203.0.113.10");
  });

  it("ignores invalid values instead of storing them", () => {
    expect(
      resolveClientIp(
        headers({
          "x-real-ip": "unknown",
          "x-forwarded-for": "not-an-ip",
        }),
      ),
    ).toBeNull();
    expect(resolveClientIp(headers({}))).toBeNull();
  });

  it("builds the metadata contract from request headers", () => {
    const userAgent =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

    expect(
      buildSignupClientMetadata(
        headers({
          "user-agent": userAgent,
          "x-real-ip": "203.0.113.10",
        }),
      ),
    ).toEqual({
      platform: "web",
      user_agent: userAgent,
      ip: "203.0.113.10",
    });
  });

  it("caps the user-agent", () => {
    const metadata = buildSignupClientMetadata(
      headers({
        "user-agent": "x".repeat(500),
      }),
    );

    expect(metadata.user_agent?.length).toBe(400);
  });
});
