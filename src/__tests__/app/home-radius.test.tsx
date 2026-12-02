import { describe, expect, mock, test } from "bun:test";
import React from "react";

const nearbyCalls: Array<{ radiusMeters: number }> = [];

let serverLocation: {
  lat: number;
  lng: number;
  radius: number;
  country?: string;
  city?: string;
  source: "cookie" | "manual";
  approximate: boolean;
} | null = null;

mock.module("@/lib/location/server-location", () => ({
  resolveServerLocation: async () => serverLocation,
}));

mock.module("@/lib/location/default-distance", () => ({
  getDefaultSearchDistance: async () => ({
    unit: "miles",
    distance: 40,
    radiusMeters: 64374,
    radiusKm: 64.374,
    source: "db_rpc",
  }),
}));

mock.module("@/lib/data/nearby-posts", () => ({
  getNearbyPosts: async (options: { radiusMeters: number }) => {
    nearbyCalls.push({ radiusMeters: options.radiusMeters });
    return { data: [], hasMore: false, nextCursor: null };
  },
}));

mock.module("@/lib/data/products", () => ({
  getProductsPaginated: async () => ({ data: [], hasMore: false, nextCursor: null }),
}));

mock.module("@/lib/data/auth", () => ({
  getAuthSession: async () => ({ user: null }),
}));

const fakeLogger = { error: mock(), info: mock(), warn: mock(), debug: mock() };
mock.module("@/lib/structured-logger", () => ({
  logger: fakeLogger,
  Logger: class {},
  createRequestLogger: async () => fakeLogger,
  createActionLogger: async () => fakeLogger,
  createRouteLogger: async () => fakeLogger,
}));

mock.module("@/lib/jsonld", () => ({
  generateBreadcrumbJsonLd: () => ({}),
  safeJsonLdStringify: () => "{}",
}));

mock.module("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));

const { default: Home } = await import("@/app/page");
const { HomeClient } = await import("@/app/HomeClient");

function findHomeClient(node: React.ReactNode): React.ReactElement<Record<string, unknown>> | null {
  if (!React.isValidElement(node)) return null;
  if (node.type === HomeClient) return node as React.ReactElement<Record<string, unknown>>;

  const children = React.Children.toArray((node.props as { children?: React.ReactNode }).children);
  for (const child of children) {
    const found = findHomeClient(child);
    if (found) return found;
  }
  return null;
}

describe("home page radius", () => {
  test("the shared resolver's 100 km wins over a mismatched location radius", async () => {
    serverLocation = {
      lat: 40.7128,
      lng: -74.006,
      radius: 50000,
      country: "US",
      source: "manual",
      approximate: false,
    };

    const result = await Home({
      searchParams: Promise.resolve({ lat: "40.7128", lng: "-74.006", radius: "100000" }),
    });
    const homeClient = findHomeClient(result);

    expect(nearbyCalls).toEqual([{ radiusMeters: 100000 }]);
    expect(homeClient?.props.radiusMeters).toBe(100000);
    expect(homeClient?.props.radiusSource).toBe("explicit");
  });
});
