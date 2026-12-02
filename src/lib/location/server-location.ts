import "server-only";

import {
  LOCATION_COOKIE_NAME,
  type ApproximateLocation,
  type LocationSource,
  isLegacyHardcodedCoordinates,
  isStaleFallbackLocation,
  parseLocationCookie,
  resolveApproximateLocationFromHeaders,
} from "@/lib/location/approximate-location";
import { getDefaultSearchDistance } from "@/lib/location/default-distance";
import { FALLBACK_RADIUS_METERS, parseRadiusMeters, resolveServerRadius } from "@/lib/location/search-radius";
import { resolvePublicIpLocation } from "@/lib/location/ip-geolocator";
import { cookies, headers } from "next/headers";

export interface ResolvedServerLocation {
  lat: number;
  lng: number;
  radius: number;
  city?: string;
  country?: string;
  source: LocationSource;
  approximate: boolean;
}

/**
 * Parses location coordinates from the search query and automatically
 * discards legacy hardcoded Berlin fallbacks (52.52, 13.405). Radius
 * resolution is separate: each resolved source goes through
 * resolveLocationRadius, which delegates the precedence decision to
 * resolveServerRadius.
 */
function parseUrlCoordinates(params: { lat?: string; lng?: string }): { lat: number; lng: number } | null {
  const lat = params.lat ? Number.parseFloat(params.lat) : null;
  const lng = params.lng ? Number.parseFloat(params.lng) : null;

  if (
    lat === null ||
    lng === null ||
    Number.isNaN(lat) ||
    Number.isNaN(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180 ||
    isLegacyHardcodedCoordinates(lat, lng)
  ) {
    return null;
  }

  return { lat, lng };
}

/**
 * A manual lat/lng link carries no country, but the browser's cookie or the
 * edge's IP country is still a safe hint for the miles-vs-km unit and the
 * regional default. It never replaces the manually chosen coordinates.
 */
function normalizeCountry(value?: string | null): string | undefined {
  const country = value?.trim().toUpperCase();
  if (!country || !/^[A-Z]{2}$/.test(country)) return undefined;
  // Cloudflare uses XX for unknown and T1 for Tor; neither is a country.
  if (country === "XX" || country === "T1") return undefined;
  return country;
}

function countryHint(
  reqHeaders: { get(name: string): string | null } | null,
  cookieLocation: ApproximateLocation | null,
): string | undefined {
  const headerCountry = normalizeCountry(reqHeaders?.get("cf-ipcountry") ?? reqHeaders?.get("x-vercel-ip-country"));
  return headerCountry ?? normalizeCountry(cookieLocation?.country);
}

/**
 * Resolve the radius for a location source through the same precedence the
 * listing pages use: explicit URL radius, saved profile, regional DB default.
 * This helper only adapts the async DB lookup; the decision itself lives in
 * resolveServerRadius.
 */
async function resolveLocationRadius({
  explicitRadiusMeters,
  profileRadiusMeters,
  country,
  useCountryDefault = true,
}: {
  explicitRadiusMeters: number | null;
  profileRadiusMeters?: number;
  country?: string;
  useCountryDefault?: boolean;
}): Promise<number> {
  const dbDistance =
    useCountryDefault && explicitRadiusMeters === null && profileRadiusMeters === undefined
      ? await getDefaultSearchDistance(country)
      : null;

  return resolveServerRadius({
    explicitRadiusMeters,
    profileRadiusMeters,
    locationRadiusMeters: dbDistance?.radiusMeters,
    dbRadiusMeters: FALLBACK_RADIUS_METERS,
  }).radiusMeters;
}

/**
 * Resolves user location for Server-Side Rendering (SSR):
 * 1. Honors explicit `distance=any` to show unrestricted global listings.
 * 2. Reads direct user-selected URL query params (`lat`, `lng`).
 * 3. Reads persistent `user-location` cookie.
 * 4. Resolves from dynamic Edge Headers (`cf-iplatitude`, `x-vercel-ip-latitude`).
 * 5. Returns null if unresolvable (zero hardcoded fallback guesses).
 */
export async function resolveServerLocation({
  searchParams,
  defaultRadius,
}: {
  searchParams: {
    lat?: string;
    lng?: string;
    radius?: string;
    distance?: string;
  };
  defaultRadius?: number;
}): Promise<ResolvedServerLocation | null> {
  // 1. Explicit unrestricted distance requested by user
  if (searchParams.distance === "any") {
    return null;
  }

  // The radius is independent of where the coordinates come from. Parsing it
  // once means a cookie/edge/IP location still honors ?radius= and a malformed
  // value can never become NaN downstream.
  const explicitRadius = parseRadiusMeters(searchParams.radius);

  // Read request hints once. A manually shared lat/lng link still benefits
  // from the visitor's edge/cookie country for its default radius and unit.
  let reqHeaders: { get(name: string): string | null } | null = null;
  try {
    reqHeaders = await headers();
  } catch {
    // Headers read failed or unavailable
  }

  let cookieLocation: ApproximateLocation | null = null;
  try {
    const cookieStore = await cookies();
    cookieLocation = parseLocationCookie(cookieStore.get(LOCATION_COOKIE_NAME)?.value);
  } catch {
    // Cookie read failed or unavailable
  }

  // 2. Direct URL coordinates (rejects legacy hardcoded fallbacks)
  const urlCoords = parseUrlCoordinates(searchParams);
  if (urlCoords) {
    const country = countryHint(reqHeaders, cookieLocation);
    // A user-chosen radius (URL or saved profile) always wins. Only a missing
    // or invalid URL radius consults the resolved country's regional default.
    const radius = await resolveLocationRadius({
      explicitRadiusMeters: explicitRadius,
      profileRadiusMeters: defaultRadius,
      country,
      useCountryDefault: Boolean(country),
    });

    return {
      lat: urlCoords.lat,
      lng: urlCoords.lng,
      radius,
      country,
      source: "manual",
      approximate: false,
    };
  }

  // 3. Persistent location cookie (rejects legacy stale fallbacks)
  if (cookieLocation && !isStaleFallbackLocation(cookieLocation)) {
    const radius = await resolveLocationRadius({
      explicitRadiusMeters: explicitRadius,
      profileRadiusMeters: defaultRadius,
      country: cookieLocation.country,
    });

    return {
      lat: cookieLocation.latitude,
      lng: cookieLocation.longitude,
      radius,
      city: cookieLocation.city,
      country: cookieLocation.country,
      source: cookieLocation.source,
      approximate: cookieLocation.approximate,
    };
  }

  // 4. Cloudflare / Vercel edge headers (real dynamic edge coordinates only)
  if (reqHeaders) {
    try {
      const edgeLoc = resolveApproximateLocationFromHeaders(reqHeaders);
      if (edgeLoc) {
        const radius = await resolveLocationRadius({
          explicitRadiusMeters: explicitRadius,
          profileRadiusMeters: defaultRadius,
          country: edgeLoc.country,
        });

        return {
          lat: edgeLoc.latitude,
          lng: edgeLoc.longitude,
          radius,
          city: edgeLoc.city,
          country: edgeLoc.country,
          source: edgeLoc.source,
          approximate: edgeLoc.approximate,
        };
      }
    } catch {
      // Headers processing failed
    }
  }

  // 5. Dynamic Public IP Geolocation lookup (local dev, staging, or non-edge hosting)
  try {
    const clientIp =
      reqHeaders?.get("cf-connecting-ip") ||
      reqHeaders?.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      reqHeaders?.get("x-real-ip") ||
      null;
    const ipLoc = await resolvePublicIpLocation(clientIp);
    if (ipLoc) {
      const radius = await resolveLocationRadius({
        explicitRadiusMeters: explicitRadius,
        profileRadiusMeters: defaultRadius,
        country: ipLoc.country,
      });

      return {
        lat: ipLoc.latitude,
        lng: ipLoc.longitude,
        radius,
        city: ipLoc.city,
        country: ipLoc.country,
        source: ipLoc.source,
        approximate: ipLoc.approximate,
      };
    }
  } catch {
    // Public IP lookup failed
  }

  // Zero hardcoded guessing: if unknown, return null for clean client resolution
  return null;
}
