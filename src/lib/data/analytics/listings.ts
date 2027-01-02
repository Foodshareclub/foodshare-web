import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import type { GeoHotspot, InventoryAge, ListingTypeDistribution, PostCreatedRow } from "./types";

/**
 * Get Inventory Aging
 * Buckets active listings by age
 */
export async function getInventoryAging(): Promise<ServerActionResult<InventoryAge[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly (use is_active, is_arranged columns)
    const { data: listings } = await supabase
      .from("posts")
      .select("created_at")
      .eq("is_active", true)
      .eq("is_arranged", false);

    const listingRows = (listings ?? []) as PostCreatedRow[];

    const now = Date.now();
    const buckets = { "0-7 days": 0, "7-30 days": 0, "30+ days": 0 };

    listingRows.forEach((l) => {
      if (!l.created_at) return;
      const daysDiff = Math.floor((now - new Date(l.created_at).getTime()) / (1000 * 60 * 60 * 24));

      if (daysDiff < 7) buckets["0-7 days"]++;
      else if (daysDiff < 30) buckets["7-30 days"]++;
      else buckets["30+ days"]++;
    });

    return serverActionSuccess([
      { bucket: "0-7 days", count: buckets["0-7 days"] },
      { bucket: "7-30 days", count: buckets["7-30 days"] },
      { bucket: "30+ days", count: buckets["30+ days"] },
    ]);
  } catch (error) {
    console.error("Failed to fetch inventory aging:", error);
    return serverActionSuccess([]);
  }
}

/**
 * Get Listing Type Distribution
 * Shows breakdown of listings by post_type (food, thing, borrow, etc.)
 */
export async function getListingTypeDistribution(): Promise<ServerActionResult<ListingTypeDistribution[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly (use is_active column)
    const { data: listings } = await supabase.from("posts").select("post_type").eq("is_active", true);

    const typeCounts: Record<string, number> = {};
    let total = 0;

    ((listings ?? []) as PostCreatedRow[]).forEach((l) => {
      const type = l.post_type || "unknown";
      typeCounts[type] = (typeCounts[type] || 0) + 1;
      total++;
    });

    const results = Object.entries(typeCounts)
      .map(([type, count]) => ({
        type,
        count,
        percentage: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.count - a.count);

    return serverActionSuccess(results);
  } catch (error) {
    console.error("Failed to fetch listing type distribution:", error);
    return serverActionSuccess([]);
  }
}

/**
 * Get Geographic Hotspots
 * Returns aggregated listing data by location for heat map visualization
 */
export async function getGeographicHotspots(): Promise<ServerActionResult<GeoHotspot[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly (use location_json for coordinates, is_active/is_arranged columns)
    const { data: listings } = await supabase
      .from("posts")
      .select("location_json,is_arranged,post_type")
      .eq("is_active", true)
      .not("location_json", "is", null);

    const listingRows = (listings ?? []) as PostCreatedRow[];

    // Grid-based aggregation - round coordinates to ~1km precision
    const grid: Record<string, { count: number; arrangedCount: number; types: Record<string, number> }> = {};

    listingRows.forEach((l) => {
      // location_json is GeoJSON: { type: "Point", coordinates: [lng, lat] }
      const locationJson = l.location_json as {
        type: string;
        coordinates: [number, number];
      } | null;
      if (!locationJson?.coordinates) return;

      const [lng, lat] = locationJson.coordinates;
      if (lat == null || lng == null) return;

      const roundedLat = Math.round(lat * 100) / 100;
      const roundedLng = Math.round(lng * 100) / 100;
      const key = `${roundedLat},${roundedLng}`;

      if (!grid[key]) {
        grid[key] = { count: 0, arrangedCount: 0, types: {} };
      }

      grid[key].count++;
      if (l.is_arranged) grid[key].arrangedCount++;

      const type = l.post_type || "unknown";
      grid[key].types[type] = (grid[key].types[type] || 0) + 1;
    });

    const results = Object.entries(grid)
      .map(([key, data]) => {
        const [lat, lng] = key.split(",").map(Number);
        // Find most common type
        const postType = Object.entries(data.types).sort((a, b) => b[1] - a[1])[0]?.[0] || "food";
        return {
          latitude: lat,
          longitude: lng,
          count: data.count,
          arrangedCount: data.arrangedCount,
          postType,
        };
      })
      .filter((h) => h.count >= 1)
      .sort((a, b) => b.count - a.count)
      .slice(0, 500);

    return serverActionSuccess(results);
  } catch (error) {
    console.error("Failed to fetch geographic hotspots:", error);
    return serverActionSuccess([]);
  }
}
