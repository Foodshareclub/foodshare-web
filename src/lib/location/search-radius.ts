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

/**
 * Parses an explicit `?radius=` value in meters. Returns null when absent or
 * invalid, and clamps to the same bounds as the server (100 m..160 km).
 */
export function parseExplicitRadiusMeters(raw?: string | null): number | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.max(100, Math.min(160000, parsed));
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
