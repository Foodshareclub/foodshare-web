/**
 * Category Mapping Utilities
 *
 * Maps between plural URL slugs and singular database post_type values
 *
 * URL Structure: /things, /foodbanks, /fridges (plural, user-facing)
 * Database: post_type = 'thing', 'foodbank', 'fridge' (singular, internal)
 */

import { slugify } from "@/lib/strings";

/**
 * Map URL slugs (both singular and plural) to singular database post_type values
 */
export const URL_TO_DB_MAP: Record<string, string> = {
  // Food
  food: "food",
  // Things (singular and plural)
  thing: "thing",
  things: "thing",
  // Borrow
  borrow: "borrow",
  // Wanted
  wanted: "wanted",
  // Foodbank (singular, plural, and camelCase from categoryConfig)
  foodbank: "foodbank",
  foodbanks: "foodbank",
  foodBank: "foodbank",
  pantry: "pantry",
  pantries: "pantry",
  // Fridge (singular and plural)
  fridge: "fridge",
  fridges: "fridge",
  // Organisation (singular and plural) - maps to business in DB
  organisation: "business",
  organisations: "business",
  // Volunteer (singular and plural)
  volunteer: "volunteer",
  volunteers: "volunteer",
  // Challenge (singular and plural)
  challenge: "challenge",
  challenges: "challenge",
  // Zero Waste
  zerowaste: "zerowaste",
  // Vegan (including hyphenated form from categoryConfig)
  vegan: "vegan",
  "vegan-food": "vegan",
  // Forum
  forum: "forum",
};

/**
 * Map singular database post_type values to plural URL slugs
 */
export const DB_TO_URL_MAP: Record<string, string> = {
  food: "food",
  thing: "things",
  borrow: "borrow",
  wanted: "wanted",
  foodbank: "foodbanks",
  pantry: "pantries",
  fridge: "fridges",
  business: "organisations",
  volunteer: "volunteers",
  challenge: "challenges",
  zerowaste: "zerowaste",
  vegan: "vegan",
  forum: "forum",
};

/**
 * Convert a plural URL slug to singular database post_type
 * @param urlSlug - The plural URL slug (e.g., "things", "foodbanks")
 * @returns The singular database value (e.g., "thing", "foodbank")
 */
export const urlToDbType = (urlSlug: string): string => {
  const normalized = urlSlug.toLowerCase();
  return URL_TO_DB_MAP[normalized] || normalized;
};

/**
 * Convert a singular database post_type to plural URL slug
 * @param dbType - The singular database value (e.g., "thing", "foodbank")
 * @returns The plural URL slug (e.g., "things", "foodbanks")
 */
export const dbToUrlType = (dbType: string): string => {
  const normalized = dbType.toLowerCase();
  return DB_TO_URL_MAP[normalized] || normalized;
};

/**
 * Detail URLs for entities that live outside `posts` (`/challenge/[id]`, `/forum/[slug]`).
 */
const NON_PRODUCT_DETAIL_SLUG: Record<string, string> = {
  challenge: "challenge",
  forum: "forum",
};

/**
 * Canonical detail route segments for `posts`-backed categories.
 * Keeps every listing on its true category path (`/food/4`, `/thing/42`,
 * `/pantry/2046`, `/organisation/9`, ...) instead of `/product/...`.
 */
export const POST_DETAIL_ROUTE_BY_DB_TYPE = {
  food: "food",
  thing: "thing",
  borrow: "borrow",
  wanted: "wanted",
  foodbank: "foodbank",
  pantry: "pantry",
  fridge: "fridge",
  business: "organisation",
  organisation: "organisation",
  volunteer: "volunteer",
  zerowaste: "zerowaste",
  vegan: "vegan",
} as const;

export const POST_DETAIL_SEGMENTS = [
  "food",
  "thing",
  "borrow",
  "wanted",
  "foodbank",
  "pantry",
  "fridge",
  "organisation",
  "volunteer",
  "zerowaste",
  "vegan",
] as const;

export type PostDetailSegment = (typeof POST_DETAIL_SEGMENTS)[number];

/**
 * Resolve the canonical top-level URL segment for any listing/entity type.
 * Always falls back to `"food"` when unknown, empty, or `"all"`.
 */
export const getPostDetailSegment = (postType: string | undefined | null): string => {
  const raw = typeof postType === "string" ? postType.trim() : "";
  const normalized = raw ? urlToDbType(raw) : "food";
  return (
    NON_PRODUCT_DETAIL_SLUG[normalized] ??
    POST_DETAIL_ROUTE_BY_DB_TYPE[normalized as keyof typeof POST_DETAIL_ROUTE_BY_DB_TYPE] ??
    "food"
  );
};

/**
 * Generate the canonical detail page URL.
 *
 * @param postType - The database post_type or category slug (e.g., "food", "thing", "fridge", "business")
 * @param id - The entity ID
 * @returns The detail page URL (e.g., "/food/4", "/thing/123", "/organisation/5", "/challenge/42")
 */
export const getProductDetailUrl = (postType: string | undefined | null, id: number | string): string => {
  return `/${getPostDetailSegment(postType)}/${id}`;
};

/**
 * The canonical `{id}-{slug}` path segment for a listing, e.g. `4-apples`.
 */
export const getProductCanonicalSlug = (product: {
  id: number;
  post_slug?: string | null;
  post_name?: string | null;
}): string => {
  const base = product.post_slug || slugify(product.post_name || "item");
  return `${product.id}-${slugify(base)}`;
};

/** Absolute canonical URL for a listing. Use for sitemap and JSON-LD. */
export const getProductCanonicalUrl = (
  product: { id: number; post_type?: string | null; post_slug?: string | null; post_name?: string | null },
  siteUrl: string,
): string =>
  `${siteUrl.replace(/\/$/, "")}/${getPostDetailSegment(product.post_type)}/${getProductCanonicalSlug(product)}`;
