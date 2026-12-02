"use server";

/**
 * Server Actions for Nearby Listings
 *
 * Client-side fetching of nearby posts after geolocation detection.
 * Supports keyset (cursor) pagination for infinite scroll.
 *
 * The feed is scoped to the requested radius. Radius parsing and clamping
 * come from the shared search-radius policy; this action never widens it.
 */

import { FALLBACK_RADIUS_METERS, parseRadiusMeters } from "@/lib/location/search-radius";
import { getNearbyPosts } from "@/lib/data/nearby-posts";
import { getProductsPaginated } from "@/lib/data/products";
import type { NearbyCursor, NearbyPost } from "@/lib/data/nearby-posts";
import type { InitialProductStateType } from "@/types/product.types";

export interface FetchNearbyListingsParams {
  lat: number;
  lng: number;
  /** Search radius in meters. Honored (clamped to [100, 160000]); no longer ignored. */
  radius?: number;
  postType?: string;
  limit?: number;
  /** Keyset cursor from the previous page, or null for the first page. */
  cursor?: NearbyCursor | null;
  searchTerm?: string;
}

export interface NearbyListingsResult {
  success: boolean;
  data: NearbyPost[];
  hasMore: boolean;
  nextCursor: NearbyCursor | null;
  /** The radius actually used (after clamping). Lets the client keep its own
   * notion of currentRadius in sync with server-side clamping. */
  radius: number;
  error?: string;
}

/**
 * Fetch nearby listings for client-side location detection.
 * Validates coordinates, clamps radius, and threads the keyset cursor through.
 */
export async function fetchNearbyListings({
  lat,
  lng,
  radius = FALLBACK_RADIUS_METERS,
  postType = "food",
  limit = 20,
  cursor = null,
  searchTerm,
}: FetchNearbyListingsParams): Promise<NearbyListingsResult> {
  // Validate coordinates — never trust client input.
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    isNaN(lat) ||
    isNaN(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    return {
      success: false,
      data: [],
      hasMore: false,
      nextCursor: null,
      radius,
      error: "Invalid coordinates",
    };
  }

  const clampedRadius = parseRadiusMeters(radius) ?? FALLBACK_RADIUS_METERS;

  try {
    const result = await getNearbyPosts({
      lat,
      lng,
      radiusMeters: clampedRadius,
      postType,
      limit,
      cursor,
      searchTerm,
    });

    return {
      success: true,
      data: result.data,
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
      radius: clampedRadius,
    };
  } catch (error) {
    console.error("[fetchNearbyListings] Error:", error);
    return {
      success: false,
      data: [],
      hasMore: false,
      nextCursor: null,
      radius: clampedRadius,
      error: error instanceof Error ? error.message : "Failed to fetch nearby listings",
    };
  }
}

/**
 * Fetch paginated products (non-location case)
 * For infinite scroll on the home page when no location is available.
 *
 * Note: this path still uses id-based keyset pagination (separate scheme from
 * the nearby path). Consolidating them is tracked as a follow-up.
 */
export async function fetchProductsPaginated(
  productType: string = "food",
  cursor?: number | null,
  searchTerm?: string,
): Promise<{
  success: boolean;
  data: InitialProductStateType[];
  hasMore: boolean;
  nextCursor: number | null;
  error?: string;
}> {
  try {
    const result = await getProductsPaginated(productType, {
      cursor,
      limit: 20,
      searchTerm,
    });

    return {
      success: true,
      data: result.data,
      hasMore: result.hasMore,
      nextCursor: result.nextCursor,
    };
  } catch (error) {
    console.error("[fetchProductsPaginated] Error:", error);
    return {
      success: false,
      data: [],
      hasMore: false,
      nextCursor: null,
      error: error instanceof Error ? error.message : "Failed to fetch products",
    };
  }
}
