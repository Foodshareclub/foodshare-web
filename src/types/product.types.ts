/**
 * Product Type Definitions
 * Centralized types for product/post data structures
 */

import type { WeeklyHours } from "@/lib/opening-hours";
import { parsePostGISPoint } from "@/utils/postgis";
import type { GeoJSONPoint, PostGISGeography } from "./postgis.types";

/**
 * Review type for product reviews
 */
export type ReviewsType = {
  id: number;
  profile_id: string;
  post_id: number;
  forum_id: number;
  challenge_id: number;
  feedback: string;
};

/**
 * Main product/post type from database
 */
export type InitialProductStateType = {
  available_hours: string;
  condition: string;
  created_at: string;
  five_star: number | null;
  four_star: number | null;
  images: string[];
  id: number;
  location: PostGISGeography;
  location_json?: GeoJSONPoint | null;
  post_address: string;
  post_stripped_address: string;
  is_arranged: boolean;
  post_description: string;
  post_like_counter: number;
  transportation: string;
  post_name: string;
  post_slug?: string | null;
  slug?: string | null;
  canonical_slug?: string | null;
  post_type: string;
  /** Partner network status, verbatim. Only set on network-managed listings. */
  partner_status?: string | null;
  network_key?: string | null;
  /** Machine-readable weekly hours; null means unknown, never closed. */
  opening_hours?: WeeklyHours | null;
  /** IANA zone the hours are evaluated in. */
  timezone?: string | null;
  is_active: boolean;
  post_views: number;
  profile_id: string;
  author_name?: string | null;
  author_avatar_url?: string | null;
  host_entity?: string | null;
  point_person_name?: string | null;
  metadata?: Record<string, unknown> | null;
  /** Database revision captured when this listing was loaded for editing. */
  version?: number | null;
  /** Food-safety fields (t_ca445aa1): ISO dates YYYY-MM-DD, date-only. */
  prepared_at?: string | null;
  use_by?: string | null;
  storage_instructions?: string | null;
  /** Allergen fields (t_cbde6ef3): closed 9-major-allergen vocabulary. */
  allergens?: string[] | null;
  may_contain?: string[] | null;
  ingredients_uncertain?: boolean | null;
  reviews?: Array<ReviewsType>;
};

/**
 * Location type for map display (subset of product data)
 */
export type LocationType = {
  id: number;
  location?: PostGISGeography;
  location_json?: GeoJSONPoint | null;
  post_name: string;
  post_type?: string;
  images?: string[];
};

/**
 * Product type with extracted coordinates (for map display)
 * Used when coordinates have been computed from PostGIS location
 */
export type ProductWithCoordinates = InitialProductStateType & {
  latitude: number;
  longitude: number;
};

/**
 * Helper to get coordinates from product (PostGIS format)
 * Checks location_json (GeoJSON from computed column) first,
 * then falls back to location field for backwards compatibility
 *
 * Best practice: Use posts_with_location view which provides location_json
 * as proper GeoJSON via ST_AsGeoJSON()
 */
export function getCoordinates(product: InitialProductStateType | LocationType): { lat: number; lng: number } | null {
  // Prefer location_json (GeoJSON from computed column via ST_AsGeoJSON)
  if ("location_json" in product && product.location_json) {
    const parsed = parsePostGISPoint(product.location_json);
    if (parsed) {
      return { lat: parsed.latitude, lng: parsed.longitude };
    }
  }

  // Fallback to location field (may be WKB hex or already parsed)
  // Note: WKB hex format cannot be parsed client-side, use posts_with_location view
  if (product.location) {
    const parsed = parsePostGISPoint(product.location);
    if (parsed) {
      return { lat: parsed.latitude, lng: parsed.longitude };
    }
  }

  return null;
}
