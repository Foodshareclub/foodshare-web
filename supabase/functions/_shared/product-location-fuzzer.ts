/**
 * Location Fuzzer for Product API
 *
 * Applies deterministic coordinate fuzzing to product listings
 * so non-owners see approximate (~100-200m offset) coordinates.
 * Owners always see exact coordinates.
 */

import { approximateLocation } from "./location-privacy.ts";

/**
 * Fuzz coordinates on a single product for non-owners.
 * Adds `coordinates_approximate: true` flag when fuzzing is applied.
 *
 * @param product - Product record (must have `id`, `latitude`, `longitude`, optionally `profile_id` and `location_json`)
 * @param requestingUserId - The authenticated user's ID (or null for anonymous)
 * @returns Product with fuzzed coordinates if user is not the owner
 */
export function fuzzProductCoordinates(
  product: Record<string, unknown>,
  requestingUserId: string | null,
): Record<string, unknown> {
  // Rows from `posts_with_location` are fuzzed by the view itself and carry
  // `coordinates_approximate: true`. Fuzzing them again would compound the
  // offset and, worse, make the API's guarantee depend on which relation a
  // handler happened to read.
  const viewAlreadyFuzzed = product.coordinates_approximate === true;
  // Fridges, food banks and standalone pantries are public places: the view
  // returns their exact point with `coordinates_approximate: false`. This list
  // must match the database's `is_public_place_post_type`; it missed pantries
  // when that function gained them, so a guest saw a moved pantry pin.
  const exactPublicPlace = product.coordinates_approximate === false &&
    (product.post_type === "fridge" || product.post_type === "foodbank" ||
      product.post_type === "pantry");

  // Owner sees exact coordinates
  if (requestingUserId && product.profile_id === requestingUserId) {
    return {
      ...product,
      coordinates_approximate: viewAlreadyFuzzed,
    };
  }

  if (viewAlreadyFuzzed || exactPublicPlace) {
    // `post_address` is already the stripped address and `location` is NULL,
    // or this is an explicitly exact public place.
    return { ...product };
  }

  // The public response must not reveal the exact pickup address or alternate
  // coordinate representations, even when the scalar coordinates are absent.
  const publicProduct: Record<string, unknown> = {
    ...product,
    post_address: typeof product.post_stripped_address === "string"
      ? product.post_stripped_address
      : null,
    location: null,
    location_json: null,
    latitude: null,
    longitude: null,
  };

  const lat = product.latitude as number | undefined;
  const lng = product.longitude as number | undefined;
  const postId = product.id as number | undefined;

  // No coordinates to fuzz
  if (lat == null || lng == null || postId == null) {
    return publicProduct;
  }

  const fuzzed = approximateLocation(lat, lng, postId);

  const result: Record<string, unknown> = {
    ...publicProduct,
    latitude: fuzzed.latitude,
    longitude: fuzzed.longitude,
    // The raw PostGIS value also contains exact coordinates.
    location: null,
    coordinates_approximate: true,
  };

  // Also fuzz location_json if present
  if (product.location_json && typeof product.location_json === "object") {
    const locJson = product.location_json as Record<string, unknown>;
    result.location_json = locJson.type === "Point"
      ? { type: "Point", coordinates: [fuzzed.longitude, fuzzed.latitude] }
      : { latitude: fuzzed.latitude, longitude: fuzzed.longitude };
  }

  return result;
}

/**
 * Batch helper: fuzz coordinates on an array of products.
 */
export function fuzzProductListCoordinates(
  products: Record<string, unknown>[],
  requestingUserId: string | null,
): Record<string, unknown>[] {
  return products.map((p) => fuzzProductCoordinates(p, requestingUserId));
}
