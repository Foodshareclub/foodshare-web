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
 * Parses location params from search query (lat, lng, radius).
 * Automatically discards legacy hardcoded Berlin fallbacks (52.52, 13.405).
 *
 * `radius` is null when absent or invalid; the caller chooses the default so a
 * malformed value can never become NaN downstream.
 */
function parseUrlCoordinates(params: {
  lat?: string;
  lng?: string;
  radius?: string;
}): { lat: number; lng: number; radius: number | null } | null {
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

  const parsedRadius = params.radius ? Number.parseInt(params.radius, 10) : null;
  const radius =
    parsedRadius !== null && Number.isFinite(parsedRadius)
      ? // Lifted ceiling to 160,000m (100 miles) so 40-mile queries are never truncated
        Math.max(100, Math.min(160000, parsedRadius))
      : null;

  return { lat, lng, radius };
}

/**
 * A manual lat/lng link carries no country, but the browser's cookie or the
 * edge's IP country is still a safe hint for the miles-vs-km unit and the
 * regional default. It never replaces the manually chosen coordinates.
 */
function countryHint(
  reqHeaders: { get(name: string): string | null } | null,
  cookieLocation: ApproximateLocation | null,
): string | undefined {
  const headerCountry = reqHeaders?.get("cf-ipcountry") ?? reqHeaders?.get("x-vercel-ip-country");
  return headerCountry || cookieLocation?.country || undefined;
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
    const dbDistance =
      urlCoords.radius === null && defaultRadius === undefined && country
        ? await getDefaultSearchDistance(country)
        : null;
    const radius = urlCoords.radius ?? defaultRadius ?? dbDistance?.radiusMeters ?? 40000;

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
    const dbDistance = defaultRadius ? null : await getDefaultSearchDistance(cookieLocation.country);
    const radius = defaultRadius ?? dbDistance?.radiusMeters ?? 40000;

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
        const dbDistance = defaultRadius ? null : await getDefaultSearchDistance(edgeLoc.country);
        const radius = defaultRadius ?? dbDistance?.radiusMeters ?? 40000;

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
      const dbDistance = defaultRadius ? null : await getDefaultSearchDistance(ipLoc.country);
      const radius = defaultRadius ?? dbDistance?.radiusMeters ?? 40000;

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
