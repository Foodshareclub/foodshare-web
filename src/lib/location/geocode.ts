/**
 * Forward geocode a free-text pickup address into WGS84 coordinates.
 * Used as a server-side fallback when listing creation omits explicit lat/lng.
 */
export async function geocodeAddress(address: string): Promise<{ latitude: number; longitude: number } | null> {
  const query = address.trim();
  if (!query) return null;

  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", query);
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("limit", "1");

    const response = await fetch(url.toString(), {
      headers: {
        Accept: "application/json",
        "User-Agent": "FoodShare/3.0 (https://foodshare.club)",
      },
      signal: AbortSignal.timeout(4000),
    });

    if (!response.ok) return null;
    const results = (await response.json()) as Array<{ lat?: string; lon?: string }>;
    const first = results?.[0];
    if (!first?.lat || !first?.lon) return null;

    const latitude = Number(first.lat);
    const longitude = Number(first.lon);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

    return { latitude, longitude };
  } catch {
    return null;
  }
}
