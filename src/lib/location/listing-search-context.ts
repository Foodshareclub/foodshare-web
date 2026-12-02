import "server-only";

import { getAuthSession } from "@/lib/data/auth";
import { getDefaultSearchDistance } from "@/lib/location/default-distance";
import {
  FALLBACK_RADIUS_METERS,
  parseRadiusMeters,
  type RadiusSource,
  resolveServerRadius,
} from "@/lib/location/search-radius";
import { resolveServerLocation, type ResolvedServerLocation } from "@/lib/location/server-location";

export interface ListingSearchContext {
  locationParams: ResolvedServerLocation | null;
  radiusMeters: number;
  radiusSource: RadiusSource;
}

/**
 * Resolves the entire server-side listing tab once: saved profile preference,
 * location, regional default and effective radius. Both the home and category
 * pages pass these exact values to their data fetch and HomeClient, so there is
 * no second place where the radius can be recomputed differently.
 */
export async function resolveListingSearchContext({
  searchParams,
  resolveLocation = true,
}: {
  searchParams: { lat?: string; lng?: string; radius?: string; distance?: string };
  resolveLocation?: boolean;
}): Promise<ListingSearchContext> {
  const session = await getAuthSession();
  const profileRadiusKm = session.user?.profile?.search_radius_km;
  const profileRadiusMeters = profileRadiusKm && profileRadiusKm > 0 ? profileRadiusKm * 1000 : undefined;

  const locationParams = resolveLocation
    ? await resolveServerLocation({ searchParams, defaultRadius: profileRadiusMeters })
    : null;

  // resolveServerLocation already resolved the radius for a real location, so
  // only the no-location shell needs the regional database default here.
  const dbDistance = locationParams ? null : await getDefaultSearchDistance();
  const { radiusMeters, source } = resolveServerRadius({
    explicitRadiusMeters: parseRadiusMeters(searchParams.radius),
    profileRadiusMeters,
    locationRadiusMeters: locationParams?.radius,
    dbRadiusMeters: dbDistance?.radiusMeters ?? FALLBACK_RADIUS_METERS,
  });

  return { locationParams, radiusMeters, radiusSource: source };
}
