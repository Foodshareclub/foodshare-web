/**
 * OG Image Statistics (Enterprise-grade)
 *
 * Fetches dynamic stats for OpenGraph images with:
 * - 5-minute in-memory cache
 * - Stale-while-revalidate pattern
 * - Centralized fallback values
 * - Sentry error tracking
 */

import { cacheLife, cacheTag } from "next/cache";

import { CACHE_TAGS } from "./cache-keys";
import { createCachedClient } from "@/lib/supabase/server";
import { createEdgeClient } from "@/lib/supabase/edge";
import * as Sentry from "@sentry/nextjs";

export interface OGStats {
  totalListings: number;
  activeUsers: number;
  foodSaved: string;
}

/**
 * Fallback stats when database is unavailable
 * Single source of truth - not duplicated elsewhere
 */
const FALLBACK_STATS: OGStats = {
  totalListings: 100,
  activeUsers: 50,
  foodSaved: "200 kg",
};

// In-memory cache for edge runtime
let cachedStats: OGStats | null = null;
let cacheTimestamp = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

/**
 * Calculate estimated food saved based on listings
 * Assumes average of 2kg per food listing
 */
function calculateFoodSaved(listingsCount: number): string {
  const kgSaved = listingsCount * 2;
  if (kgSaved >= 1000) {
    return `${(kgSaved / 1000).toFixed(1)} tons`;
  }
  return `${kgSaved} kg`;
}

/**
 * Get stats for OG images
 *
 * Features:
 * - Returns cached data if fresh (< 5 min old)
 * - On error, returns stale cache or fallback
 * - Never throws - always returns valid stats
 */
export async function getOGStats(): Promise<OGStats> {
  const now = Date.now();

  // Return cached if fresh
  if (cachedStats && now - cacheTimestamp < CACHE_TTL) {
    return cachedStats;
  }

  try {
    const supabase = createEdgeClient();

    // Parallel queries for performance
    // `profiles_public`, not `profiles`: this client is the anon key, and
    // profiles is now owner-or-admin only. Counting the projection is the same
    // number — it has one row per publicly visible member — and reading
    // `profiles` here would have silently counted zero, which renders as a
    // healthy-looking "0 members" in the social card.
    const [listingsResult, usersResult] = await Promise.all([
      supabase.from("posts").select("id", { count: "exact", head: true }).eq("is_active", true),
      supabase.from("profiles_public").select("id", { count: "exact", head: true }),
    ]);

    const totalListings = listingsResult.count || 0;
    const activeUsers = usersResult.count || 0;

    const stats: OGStats = {
      totalListings,
      activeUsers,
      foodSaved: calculateFoodSaved(totalListings),
    };

    // Update cache
    cachedStats = stats;
    cacheTimestamp = now;

    return stats;
  } catch (error) {
    // Report to Sentry for monitoring
    Sentry.captureException(error, {
      tags: {
        component: "og-image",
        function: "getOGStats",
      },
      extra: {
        hasCachedStats: !!cachedStats,
        cacheAge: cachedStats ? now - cacheTimestamp : null,
      },
    });
    console.error("[OG Stats] Error fetching stats:", error);
    // Return stale cache if available, otherwise fallback
    return cachedStats || FALLBACK_STATS;
  }
}

/**
 * Get seasonal theme based on current date
 */
export function getSeasonalTheme(): {
  season: "winter" | "spring" | "summer" | "fall";
  accent: string;
  emoji: string;
} {
  const month = new Date().getMonth();

  if (month >= 11 || month <= 1) {
    return { season: "winter", accent: "#A5D8FF", emoji: "❄️" };
  }
  if (month >= 2 && month <= 4) {
    return { season: "spring", accent: "#B2F2BB", emoji: "🌸" };
  }
  if (month >= 5 && month <= 7) {
    return { season: "summer", accent: "#FFE066", emoji: "☀️" };
  }
  return { season: "fall", accent: "#FFBD7A", emoji: "🍂" };
}

export interface AppRatingStats {
  ratingValue: string;
  ratingCount: string;
}

// Fallback ratings when data unavailable
const FALLBACK_RATING: AppRatingStats = {
  ratingValue: "4.8",
  ratingCount: "100",
};

/**
 * Get aggregate app rating stats for SoftwareApplication schema.
 *
 * Never throws: this feeds the root layout's JSON-LD hole, which renders on
 * every route, so a database blip must degrade to FALLBACK_RATING instead of
 * breaking the shell.
 */
export async function getAppRatingStats(): Promise<AppRatingStats> {
  try {
    return await fetchAppRatingStats();
  } catch (error) {
    Sentry.captureException(error, {
      tags: {
        component: "jsonld",
        function: "getAppRatingStats",
      },
    });
    console.error("[App Rating] Error fetching stats:", error);
    return FALLBACK_RATING;
  }
}

/**
 * Cached read of the rating aggregate ('use cache'): the root layout calls
 * this on every route, so without the cache every request hit Postgres.
 * A cached read returns real data or throws — the fallback lives in the
 * wrapper above, so a blip is never baked into the cache for a profile
 * window. `long` matches the retired in-memory TTL (1h stale).
 */
async function fetchAppRatingStats(): Promise<AppRatingStats> {
  "use cache";
  cacheLife("long");
  // No write path invalidates ratings yet; the tag is the handle by which
  // they could be invalidated if that changes (same posture as YEAR).
  cacheTag(CACHE_TAGS.APP_RATING_STATS);

  const supabase = createCachedClient();

  // Aggregate ratings from reviews table
  const { data, error } = await supabase.from("reviews").select("reviewed_rating");
  if (error) throw new Error(error.message);

  type RatingRow = { reviewed_rating: number | null };
  const rows = (data ?? []) as RatingRow[];
  const validRatings = rows.filter((r) => r.reviewed_rating != null && r.reviewed_rating > 0);
  if (validRatings.length === 0) throw new Error("no_ratings");

  const totalRatings = validRatings.length;
  const avgRating = validRatings.reduce((sum, r) => sum + (r.reviewed_rating || 0), 0) / totalRatings;

  return {
    ratingValue: avgRating.toFixed(1),
    ratingCount: totalRatings.toString(),
  };
}
