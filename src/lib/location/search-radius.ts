/**
 * Pure search-radius policy shared by the server-rendered tab, the client
 * feed and the empty state. Kept free of Supabase/server imports so a client
 * component can use the exact same rules as SSR.
 *
 * The database (`get_default_search_radius`) remains the source of truth for
 * the default distance: 40 miles in US/GB/MM/LR, 40 km everywhere else. These
 * constants are the authoritative fallback used while the RPC is unavailable.
 */

export const MILES_COUNTRIES = new Set(["US", "GB", "MM", "LR"]);
export const METERS_PER_MILE = 1609.344;
export const DB_DEFAULT_MILES = 40;
export const DB_DEFAULT_KM = 40;
export const DB_DEFAULT_MILES_METERS = Math.round(DB_DEFAULT_MILES * METERS_PER_MILE); // 64374
export const DB_DEFAULT_KM_METERS = DB_DEFAULT_KM * 1000; // 40000

/** The single radius bounds contract for URL parsing, the feed and the route. */
export const MIN_RADIUS_METERS = 100;
export const MAX_RADIUS_METERS = 160000; // 160 km / 100 miles
export const FALLBACK_RADIUS_METERS = DB_DEFAULT_KM_METERS; // 40 km

/** The filter UI deliberately exposes a narrower product range than the server. */
export const FILTER_MIN_RADIUS_KM = 1;
export const FILTER_MAX_RADIUS_KM = 100;

/** Why the tab is searching at its current radius. */
export type RadiusSource = "explicit" | "profile" | "default";

export function isMilesCountry(countryCode?: string | null): boolean {
  return Boolean(countryCode && MILES_COUNTRIES.has(countryCode.toUpperCase().trim()));
}

/** The regional default for a resolved country, in meters. */
export function defaultRadiusMeters(countryCode?: string | null): number {
  return isMilesCountry(countryCode) ? DB_DEFAULT_MILES_METERS : DB_DEFAULT_KM_METERS;
}

/**
 * Resolves the radius used by a server-rendered category or home tab. An
 * explicit URL radius or saved profile radius always wins; otherwise the
 * resolved location or the database regional default is used.
 */
export function resolveServerRadius({
  explicitRadiusMeters,
  profileRadiusMeters,
  locationRadiusMeters,
  dbRadiusMeters,
}: {
  explicitRadiusMeters: number | null;
  profileRadiusMeters?: number;
  locationRadiusMeters?: number;
  dbRadiusMeters: number;
}): { radiusMeters: number; source: RadiusSource } {
  const source: RadiusSource =
    explicitRadiusMeters !== null ? "explicit" : profileRadiusMeters !== undefined ? "profile" : "default";
  return {
    radiusMeters: explicitRadiusMeters ?? profileRadiusMeters ?? locationRadiusMeters ?? dbRadiusMeters,
    source,
  };
}

/** Clamp any finite radius into the one supported range. */
export function clampRadiusMeters(meters: number): number {
  if (!Number.isFinite(meters)) return MIN_RADIUS_METERS;
  return Math.max(MIN_RADIUS_METERS, Math.min(MAX_RADIUS_METERS, meters));
}

/**
 * The one radius parser. Takes a URL value or number, returns null when absent
 * or malformed, and otherwise clamps to [100 m, 160 km].
 */
export function parseRadiusMeters(value?: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  // Number(), not parseInt(): a URL value like "1e3" is a valid 1 km radius,
  // while a malformed suffix must be rejected rather than silently truncated.
  // Meters are kept as given; only display rounds to a readable unit.
  const parsed = typeof value === "number" ? value : Number(value.trim());
  return Number.isFinite(parsed) ? clampRadiusMeters(parsed) : null;
}

/** UI/search-box adapter: a malformed value falls back to the supported default. */
export function parseRadiusWithFallback(value?: string | number | null, fallback = 5000): number {
  return parseRadiusMeters(value) ?? clampRadiusMeters(fallback);
}

/**
 * The radius a client-resolved location should search at.
 *
 * A user-chosen radius (explicit query param or saved profile preference) is
 * always preserved. Only the regional default is re-derived when the client
 * resolves a different country than SSR did; otherwise the server-provided
 * radius stays authoritative (it may come from the database, not constants).
 */
export function resolveClientRadiusMeters({
  country,
  source,
  fallbackMeters,
  initialCountry,
}: {
  country?: string | null;
  source: RadiusSource;
  fallbackMeters: number;
  initialCountry?: string | null;
}): number {
  if (source !== "default" || !country) return fallbackMeters;
  if (initialCountry && country.toUpperCase().trim() === initialCountry.toUpperCase().trim()) {
    return fallbackMeters;
  }
  return defaultRadiusMeters(country);
}

/**
 * Formats the searched radius for the empty state. Country decides the unit;
 * a region-qualified locale is only the fallback when the location carries no
 * country (for example hand-typed coordinates).
 */
export function formatSearchRadius(
  meters: number,
  { country, locale }: { country?: string | null; locale?: string | null },
): string {
  const usesMiles = country
    ? isMilesCountry(country)
    : locale === "en-US" || locale === "en_US" || locale === "en-GB" || locale === "en_GB";
  const value = usesMiles ? meters / METERS_PER_MILE : meters / 1000;
  // Whole units read naturally for the regional defaults; an explicit or
  // profile radius keeps one decimal so 12,345 m shows 12.3 km, not 12 km.
  const rounded = Math.round(value * 10) / 10;
  const display = Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
  return `${display} ${usesMiles ? "miles" : "km"}`;
}

/** Haversine distance in meters between two WGS84 points. */
export function distanceMetersBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const r = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * r * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/** Compact card-level distance label (e.g. "0.8 mi away", "1.4 km away"). */
export function formatShortDistance(
  meters: number,
  { country, locale }: { country?: string | null; locale?: string | null },
): string {
  const usesMiles = country
    ? isMilesCountry(country)
    : locale === "en-US" || locale === "en_US" || locale === "en-GB" || locale === "en_GB";
  const value = usesMiles ? meters / METERS_PER_MILE : meters / 1000;
  const rounded = value < 10 ? Math.max(0.1, Math.round(value * 10) / 10) : Math.round(value);
  const display = Number.isInteger(rounded) ? rounded.toFixed(0) : rounded.toFixed(1);
  return `${display} ${usesMiles ? "mi" : "km"} away`;
}
