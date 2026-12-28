import type { NearbyPost } from "@/lib/data/nearby-posts";
import type { InitialProductStateType } from "@/types/product.types";

// ============================================================================
// Feed requests
//
// Both feeds are GET reads. proxy.ts applies its 30/minute mutation limiter to
// POSTs without a path filter, so a read behind a Server Action would spend
// the same budget as a real write. `success: false` on failure is load-bearing:
// the client keeps the products it already has, whereas an empty `data` array
// would blank the feed.
// ============================================================================

interface NearbyListingsResponse {
  success: boolean;
  data: NearbyPost[];
  hasMore: boolean;
  nextCursor: string | null;
  radius: number;
  error?: string;
}

export async function requestNearbyListings(params: {
  lat: number;
  lng: number;
  radius: number;
  postType: string;
  searchTerm?: string;
  cursor: string | null;
}): Promise<NearbyListingsResponse> {
  const query = new URLSearchParams({
    lat: String(params.lat),
    lng: String(params.lng),
    radius: String(params.radius),
    type: params.postType,
  });
  if (params.searchTerm) query.set("q", params.searchTerm);
  if (params.cursor) query.set("cursor", params.cursor);

  try {
    const response = await fetch(`/api/listings/nearby?${query.toString()}`);
    if (!response.ok) {
      return {
        success: false,
        data: [],
        hasMore: false,
        nextCursor: null,
        radius: params.radius,
      };
    }
    return (await response.json()) as NearbyListingsResponse;
  } catch {
    return {
      success: false,
      data: [],
      hasMore: false,
      nextCursor: null,
      radius: params.radius,
    };
  }
}

interface ListingPageResponse {
  success: boolean;
  data: InitialProductStateType[];
  hasMore: boolean;
  nextCursor: number | null;
  error?: string;
}

export async function requestListingPage(
  productType: string,
  cursor: number | null,
  searchTerm?: string,
): Promise<ListingPageResponse> {
  const query = new URLSearchParams({ type: productType });
  if (cursor !== null) query.set("cursor", String(cursor));
  if (searchTerm) query.set("q", searchTerm);

  try {
    const response = await fetch(`/api/listings?${query.toString()}`);
    if (!response.ok) {
      return { success: false, data: [], hasMore: false, nextCursor: null };
    }
    return (await response.json()) as ListingPageResponse;
  } catch {
    return { success: false, data: [], hasMore: false, nextCursor: null };
  }
}
