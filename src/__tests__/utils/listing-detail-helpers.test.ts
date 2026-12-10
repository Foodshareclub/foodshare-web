import { describe, expect, it } from "bun:test";
import type { InitialProductStateType } from "@/types/product.types";
import {
  buildDirectionsHref,
  buildNeighborhoodMapHref,
  getCategoryNavMeta,
  getSafeDisplayCoordinates,
} from "@/app/food/[id]/listing-detail-helpers";

function makeListing(overrides: Partial<InitialProductStateType>): InitialProductStateType {
  return {
    id: 42,
    post_name: "Neighborhood Pantry",
    post_description: "Open access shelf-stable goods",
    post_type: "pantry",
    post_address: "1234 Main St, Sacramento, CA",
    post_stripped_address: "Sacramento, CA",
    available_hours: "24/7",
    images: [],
    is_active: true,
    is_arranged: false,
    profile_id: "user-1",
    post_like_counter: 0,
    post_views: 12,
    created_at: "2026-12-01T00:00:00Z",
    location_json: {
      type: "Point",
      coordinates: [-121.4944, 38.5816],
    },
    ...overrides,
  } as InitialProductStateType;
}

describe("getCategoryNavMeta", () => {
  it("resolves category routes without singular/plural 404 mismatches", () => {
    expect(getCategoryNavMeta("food")).toEqual({
      feedHref: "/food",
      mapSlug: "food",
      categoryKey: "categories.food",
    });
    expect(getCategoryNavMeta("pantry")).toEqual({
      feedHref: "/pantry",
      mapSlug: "pantry",
      categoryKey: "categories.pantries",
    });
    expect(getCategoryNavMeta("thing")).toEqual({
      feedHref: "/thing",
      mapSlug: "things",
      categoryKey: "categories.things",
    });
    expect(getCategoryNavMeta("business")).toEqual({
      feedHref: "/organisation",
      mapSlug: "organisations",
      categoryKey: "categories.organisations",
    });
  });
});

describe("getSafeDisplayCoordinates & map/direction helpers", () => {
  it("preserves exact coordinates and allows Get Directions for public community sites", () => {
    const pantry = makeListing({ post_type: "pantry" });
    const coords = getSafeDisplayCoordinates(pantry);
    expect(coords).toEqual({ lat: 38.5816, lng: -121.4944, isExact: true });
    expect(buildNeighborhoodMapHref("pantry", coords)).toBe("/map/pantry?lat=38.58160&lng=-121.49440");
    expect(buildDirectionsHref(coords)).toBe(
      "https://www.google.com/maps/dir/?api=1&destination=38.581600%2C-121.494400",
    );
  });

  it("approximates home food listings and omits direct Google Maps directions to protect privacy", () => {
    const homeFood = makeListing({ id: 99, post_type: "food" });
    const coords = getSafeDisplayCoordinates(homeFood);
    expect(coords).not.toBeNull();
    expect(coords?.isExact).toBe(false);
    expect(coords?.lat).not.toBe(38.5816);
    expect(coords?.lng).not.toBe(-121.4944);
    expect(buildDirectionsHref(coords)).toBeNull();

    const mapHref = buildNeighborhoodMapHref("food", coords);
    expect(mapHref.startsWith("/map/food?lat=")).toBe(true);
    expect(mapHref).not.toContain("38.58160");
  });

  it("handles missing coordinates gracefully", () => {
    const noCoords = makeListing({ location_json: undefined, location: undefined });
    const coords = getSafeDisplayCoordinates(noCoords);
    expect(coords).toBeNull();
    expect(buildNeighborhoodMapHref("fridge", coords)).toBe("/map/fridges");
    expect(buildDirectionsHref(coords)).toBeNull();
  });
});
