/**
 * Analytics Data Layer
 *
 * Cached data fetching functions for analytics.
 * Moved from server actions to follow the architecture rule:
 * Server Actions handle WRITES; data layer handles READS.
 */

import { guardAdmin, requireAdmin } from "@/lib/data/admin-check";
import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

interface ProfileCreatedRow {
  id: string;
  created_time: string | null;
  last_seen_at: string | null;
}

interface PostCreatedRow {
  created_at: string | null;
  is_active?: boolean | null;
  is_arranged?: boolean | null;
  post_type?: string | null;
  post_views?: number | null;
  post_like_counter?: number | null;
  profile_id?: string | null;
  location_json?: unknown;
  profiles?: { nickname?: string | null } | null;
}

interface PostEngagementTotals {
  total_views: number | null;
  total_likes: number | null;
  listings_counted: number | null;
}

// ============================================================================
// Types
// ============================================================================

export interface AnalyticsSummary {
  totalUsers: number;
  activeUsers: number;
  activeUsers7d: number;
  totalListings: number;
  activeListings: number;
  arrangedListings: number;
  listingsChange: number;
  usersChange: number;
  activeUsersChange: number;
  arrangedChange: number;
  foodSavedKg: number;
  // Engagement metrics
  totalConversations: number;
  totalViews: number;
  totalLikes: number;
  usersWithPosts: number;
  newUsersThisMonth: number;
  newListingsThisMonth: number;
}

export interface MonthlyGrowth {
  month: string;
  users: number;
  listings: number;
}

export interface DailyActiveUsers {
  date: string;
  count: number;
}

export interface FunnelStep {
  step: string;
  count: number;
  dropoff: number;
}

export interface RetentionCohort {
  cohort: string; // "2024-01"
  size: number;
  month1: number; // Percentage or count returning in month 1
  month2: number;
}

export interface InventoryAge {
  bucket: string;
  count: number;
}

export interface ListingTypeDistribution {
  type: string;
  count: number;
  percentage: number;
}

export interface TopSharer {
  userId: string;
  nickname: string;
  arrangedCount: number;
  totalListings: number;
}

export interface SyncStatus {
  tableName: string;
  lastSyncAt: string | null;
  recordsSynced: number;
  syncMode: string;
}

export interface GeoHotspot {
  latitude: number;
  longitude: number;
  count: number;
  arrangedCount: number;
  postType: string;
}

export interface HourlyActivity {
  hour: number;
  listingCount: number;
  eventCount: number;
}

// ============================================================================
// Read Functions
// ============================================================================

export async function getAnalyticsSummary(): Promise<ServerActionResult<AnalyticsSummary>> {
  // Platform-wide business metrics, so admin-only. The `is_active`/count
  // columns here are exactly the kind of thing a normal member has no
  // business reading, and the RLS policies behind them are not the only
  // thing that should decide.
  await requireAdmin();

  const supabase = await createClient();

  // Query Supabase directly (MotherDuck doesn't work in the container)
  // Note: profiles uses created_time, last_seen_at; posts uses is_active, is_arranged
  const thirtyDaysAgo = new Date();
  thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
  const sixtyDaysAgo = new Date();
  sixtyDaysAgo.setDate(sixtyDaysAgo.getDate() - 60);
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const thirty = thirtyDaysAgo.toISOString();
  const sixty = sixtyDaysAgo.toISOString();
  const seven = sevenDaysAgo.toISOString();

  // Every one of these is an independent count. They were awaited in
  // sequence, so the dashboard paid twelve serialised round trips, and the
  // caller fires eight actions like this at once. `head: true` means no
  // rows come back, only the count.
  const [
    totalUsers,
    activeUsers,
    activeUsers7d,
    totalListings,
    activeListings,
    arrangedListings,
    usersThisMonth,
    usersLastMonth,
    listingsThisMonth,
    listingsLastMonth,
    totalConversations,
    usersWithPosts,
    engagement,
  ] = await Promise.all([
    supabase.from("profiles").select("*", { count: "exact", head: true }),
    supabase.from("profiles").select("*", { count: "exact", head: true }).gte("last_seen_at", thirty),
    supabase.from("profiles").select("*", { count: "exact", head: true }).gte("last_seen_at", seven),
    supabase.from("posts").select("*", { count: "exact", head: true }),
    supabase.from("posts").select("*", { count: "exact", head: true }).eq("is_active", true).eq("is_arranged", false),
    supabase.from("posts").select("*", { count: "exact", head: true }).eq("is_arranged", true),
    supabase.from("profiles").select("*", { count: "exact", head: true }).gte("created_time", thirty),
    supabase
      .from("profiles")
      .select("*", { count: "exact", head: true })
      .gte("created_time", sixty)
      .lt("created_time", thirty),
    supabase.from("posts").select("*", { count: "exact", head: true }).gte("created_at", thirty),
    supabase
      .from("posts")
      .select("*", { count: "exact", head: true })
      .gte("created_at", sixty)
      .lt("created_at", thirty),
    supabase.from("rooms").select("*", { count: "exact", head: true }),
    supabase.from("posts").select("profile_id", { count: "exact", head: true }).not("profile_id", "is", null),
    // Summed in the database. This used to be
    // `.from("posts").select("post_views,post_like_counter")` with no filter,
    // which transferred every row of the largest table in the schema into
    // this process to add up two columns.
    supabase.rpc("get_post_engagement_totals"),
  ]);

  // A count that fails looks exactly like a count of zero unless the error
  // is looked at. Report it.
  for (const [label, result] of [
    ["total users", totalUsers],
    ["active users", activeUsers],
    ["7-day active users", activeUsers7d],
    ["total listings", totalListings],
    ["active listings", activeListings],
    ["arranged listings", arrangedListings],
    ["new users this month", usersThisMonth],
    ["new users last month", usersLastMonth],
    ["new listings this month", listingsThisMonth],
    ["new listings last month", listingsLastMonth],
    ["conversations", totalConversations],
    ["users with posts", usersWithPosts],
    ["engagement totals", engagement],
  ] as const) {
    if (result.error) {
      return serverActionError(`Analytics unavailable: ${label} failed to load`, "DATABASE_ERROR");
    }
  }

  const totals = (engagement.data?.[0] ?? {}) as Partial<PostEngagementTotals>;

  // Calculate percentage changes
  const usersChange =
    usersLastMonth.count && usersLastMonth.count > 0
      ? (((usersThisMonth.count || 0) - usersLastMonth.count) / usersLastMonth.count) * 100
      : 0;

  const listingsChange =
    listingsLastMonth.count && listingsLastMonth.count > 0
      ? (((listingsThisMonth.count || 0) - listingsLastMonth.count) / listingsLastMonth.count) * 100
      : 0;

  // Estimate food saved: ~2kg average per arranged listing
  const foodSavedKg = (arrangedListings.count || 0) * 2;

  return serverActionSuccess({
    totalUsers: totalUsers.count || 0,
    activeUsers: activeUsers.count || 0,
    activeUsers7d: activeUsers7d.count || 0,
    totalListings: totalListings.count || 0,
    activeListings: activeListings.count || 0,
    arrangedListings: arrangedListings.count || 0,
    listingsChange: Math.round(listingsChange * 10) / 10,
    usersChange: Math.round(usersChange * 10) / 10,
    activeUsersChange: 0,
    arrangedChange: 0,
    foodSavedKg,
    totalConversations: totalConversations.count || 0,
    totalViews: Number(totals.total_views ?? 0),
    totalLikes: Number(totals.total_likes ?? 0),
    usersWithPosts: usersWithPosts.count || 0,
    newUsersThisMonth: usersThisMonth.count || 0,
    newListingsThisMonth: listingsThisMonth.count || 0,
  });
}

export async function getMonthlyGrowth(): Promise<ServerActionResult<MonthlyGrowth[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) {
      return serverActionError("Unauthorized", "UNAUTHORIZED");
    }

    // Query Supabase directly for last 12 months
    // Note: profiles uses created_time, posts uses created_at
    const twelveMonthsAgo = new Date();
    twelveMonthsAgo.setDate(1);
    twelveMonthsAgo.setMonth(twelveMonthsAgo.getMonth() - 12);

    const { data: users } = await supabase
      .from("profiles")
      .select("created_time")
      .gte("created_time", twelveMonthsAgo.toISOString());

    const { data: listings } = await supabase
      .from("posts")
      .select("created_at")
      .gte("created_at", twelveMonthsAgo.toISOString());

    const userRows = (users ?? []) as ProfileCreatedRow[];
    const listingRows = (listings ?? []) as PostCreatedRow[];

    // Aggregate by month
    const monthlyData: Record<string, { users: number; listings: number }> = {};

    // Initialize last 12 months. Pin the day to the 1st before shifting the
    // month: setMonth keeps the day-of-month, so on the 29th-31st a shift into
    // a shorter month (e.g. Feb 29 -> Mar 1) collides with the next bucket and
    // silently drops a month.
    for (let i = 11; i >= 0; i--) {
      const date = new Date();
      date.setDate(1);
      date.setMonth(date.getMonth() - i);
      const monthKey = date.toLocaleString("en-US", { month: "short" });
      monthlyData[monthKey] = { users: 0, listings: 0 };
    }

    userRows.forEach((u) => {
      if (u.created_time) {
        const date = new Date(u.created_time);
        const monthKey = date.toLocaleString("en-US", { month: "short" });
        if (monthlyData[monthKey]) {
          monthlyData[monthKey].users++;
        }
      }
    });

    listingRows.forEach((l) => {
      if (l.created_at) {
        const date = new Date(l.created_at);
        const monthKey = date.toLocaleString("en-US", { month: "short" });
        if (monthlyData[monthKey]) {
          monthlyData[monthKey].listings++;
        }
      }
    });

    const results = Object.entries(monthlyData).map(([month, data]) => ({
      month,
      users: data.users,
      listings: data.listings,
    }));

    return serverActionSuccess(results);
  } catch (error) {
    console.error("Failed to fetch growth data:", error);
    return serverActionSuccess([]);
  }
}

/**
 * Get Daily Active Users (DAU) for the last 30 days
 */
export async function getDailyActiveUsers(): Promise<ServerActionResult<DailyActiveUsers[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly for last 30 days (use last_seen_at for activity)
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const { data: users } = await supabase
      .from("profiles")
      .select("last_seen_at")
      .gte("last_seen_at", thirtyDaysAgo.toISOString());

    const userRows = (users ?? []) as ProfileCreatedRow[];

    // Aggregate by day
    const dailyData: Record<string, number> = {};

    userRows.forEach((u) => {
      if (u.last_seen_at) {
        const date = u.last_seen_at.substring(0, 10);
        dailyData[date] = (dailyData[date] || 0) + 1;
      }
    });

    const results = Object.entries(dailyData)
      .map(([date, count]) => ({ date, count }))
      .sort((a, b) => a.date.localeCompare(b.date));

    return serverActionSuccess(results);
  } catch (error) {
    console.error("Failed to fetch DAU:", error);
    return serverActionSuccess([]);
  }
}

/**
 * Get Conversion Funnel Data
 */
export async function getConversionFunnel(): Promise<ServerActionResult<FunnelStep[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly
    const { count: totalListings } = await supabase.from("posts").select("*", { count: "exact", head: true });

    // Get listings that have been requested (have rooms)
    const { count: requestedListings } = await supabase.from("rooms").select("*", { count: "exact", head: true });

    // Get arranged listings (use is_arranged column)
    const { count: arrangedListings } = await supabase
      .from("posts")
      .select("*", { count: "exact", head: true })
      .eq("is_arranged", true);

    const listings = totalListings || 0;
    const requests = requestedListings || 0;
    const arranged = arrangedListings || 0;

    return serverActionSuccess([
      { step: "Listings", count: listings, dropoff: 0 },
      { step: "Requests", count: requests, dropoff: listings > 0 ? 1 - requests / listings : 0 },
      { step: "Arranged", count: arranged, dropoff: requests > 0 ? 1 - arranged / requests : 0 },
    ]);
  } catch (error) {
    console.error("Failed to fetch funnel:", error);
    return serverActionSuccess([]);
  }
}

/**
 * Get User Retention Cohorts
 * Groups users by signup month and checks for subsequent activity
 */
export async function getUserRetentionCohorts(): Promise<ServerActionResult<RetentionCohort[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly (profiles uses created_time, last_seen_at)
    const sixMonthsAgo = new Date();
    sixMonthsAgo.setMonth(sixMonthsAgo.getMonth() - 6);

    const { data: users } = await supabase
      .from("profiles")
      .select("id,created_time,last_seen_at")
      .gte("created_time", sixMonthsAgo.toISOString());

    const userRows = (users ?? []) as ProfileCreatedRow[];

    // Group by cohort month
    const cohorts: Record<string, { size: number; month1: number; month2: number }> = {};

    userRows.forEach((u) => {
      if (!u.created_time) return;
      const cohort = u.created_time.substring(0, 7);

      if (!cohorts[cohort]) cohorts[cohort] = { size: 0, month1: 0, month2: 0 };
      cohorts[cohort].size++;

      // Check if user was active in month 1 and month 2
      if (u.last_seen_at && u.created_time) {
        const created = new Date(u.created_time);
        const lastSeen = new Date(u.last_seen_at);
        const monthsDiff =
          (lastSeen.getFullYear() - created.getFullYear()) * 12 + (lastSeen.getMonth() - created.getMonth());

        if (monthsDiff >= 1) cohorts[cohort].month1++;
        if (monthsDiff >= 2) cohorts[cohort].month2++;
      }
    });

    const results = Object.entries(cohorts)
      .map(([cohort, data]) => ({ cohort, ...data }))
      .sort((a, b) => b.cohort.localeCompare(a.cohort))
      .slice(0, 6);

    return serverActionSuccess(results);
  } catch (error) {
    console.error("Failed to fetch cohorts:", error);
    return serverActionSuccess([]);
  }
}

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
 * Get Top Sharers
 * Users with most arranged (successful) listings
 */
export async function getTopSharers(limit = 10): Promise<ServerActionResult<TopSharer[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly - get listings with profile info (use is_arranged column)
    const { data: listings } = await supabase
      .from("posts")
      .select("profile_id,is_arranged,profiles(nickname)")
      .not("profile_id", "is", null);

    const listingRows = (listings ?? []) as PostCreatedRow[];

    // Aggregate by user
    const userStats: Record<string, { nickname: string; totalListings: number; arrangedCount: number }> = {};

    listingRows.forEach((l) => {
      const userId = l.profile_id;
      if (!userId) return;

      if (!userStats[userId]) {
        userStats[userId] = {
          nickname: (l.profiles as { nickname?: string } | null)?.nickname || "Anonymous",
          totalListings: 0,
          arrangedCount: 0,
        };
      }

      userStats[userId].totalListings++;
      if (l.is_arranged) userStats[userId].arrangedCount++;
    });

    const results = Object.entries(userStats)
      .map(([userId, data]) => ({ userId, ...data }))
      .filter((u) => u.arrangedCount > 0)
      .sort((a, b) => b.arrangedCount - a.arrangedCount)
      .slice(0, limit);

    return serverActionSuccess(results);
  } catch (error) {
    console.error("Failed to fetch top sharers:", error);
    return serverActionSuccess([]);
  }
}

/**
 * Get Sync Status
 * Returns metadata about the data source
 */
export async function getSyncStatus(): Promise<ServerActionResult<SyncStatus[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Return info about Supabase tables since we're querying directly
    const { count: profileCount } = await supabase.from("profiles").select("*", { count: "exact", head: true });

    const { count: postCount } = await supabase.from("posts").select("*", { count: "exact", head: true });

    const { count: roomCount } = await supabase.from("rooms").select("*", { count: "exact", head: true });

    return serverActionSuccess([
      {
        tableName: "profiles",
        lastSyncAt: new Date().toISOString(),
        recordsSynced: profileCount || 0,
        syncMode: "direct",
      },
      {
        tableName: "posts",
        lastSyncAt: new Date().toISOString(),
        recordsSynced: postCount || 0,
        syncMode: "direct",
      },
      {
        tableName: "rooms",
        lastSyncAt: new Date().toISOString(),
        recordsSynced: roomCount || 0,
        syncMode: "direct",
      },
    ]);
  } catch (error) {
    console.error("Failed to fetch sync status:", error);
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

/**
 * Get Activity by Hour
 * Returns listing and event activity grouped by hour of day
 */
export async function getActivityByHour(): Promise<ServerActionResult<HourlyActivity[]>> {
  try {
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return serverActionError("Unauthorized", "UNAUTHORIZED");

    // Query Supabase directly
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const { data: listings } = await supabase
      .from("posts")
      .select("created_at")
      .gte("created_at", thirtyDaysAgo.toISOString());

    const listingRows = (listings ?? []) as PostCreatedRow[];

    // Aggregate by hour
    const hourlyData: Record<number, { listingCount: number; eventCount: number }> = {};

    // Initialize all hours
    for (let i = 0; i < 24; i++) {
      hourlyData[i] = { listingCount: 0, eventCount: 0 };
    }

    listingRows.forEach((l) => {
      if (l.created_at) {
        const hour = new Date(l.created_at).getHours();
        hourlyData[hour].listingCount++;
      }
    });

    const results = Object.entries(hourlyData)
      .map(([hour, data]) => ({
        hour: Number.parseInt(hour),
        listingCount: data.listingCount,
        eventCount: data.eventCount,
      }))
      .sort((a, b) => a.hour - b.hour);

    return serverActionSuccess(results);
  } catch (error) {
    console.error("Failed to fetch hourly activity:", error);
    return serverActionSuccess([]);
  }
}

// ============================================================================
// Referral growth funnel (card t_ad9d7d80)
// ============================================================================
//
// share → landing → signup funnel per ref code / channel / week, joining
// user_events × referral_attributions × referral_codes.
//
// PRIVACY/ACCESS: this is the sanctioned IN-ESTATE row-level consumer — the
// admin client (service role) is required because owner-read RLS cannot
// aggregate across users (the card's gate: admin queries use the admin
// client, not createClient). The warehouse side is aggregate-only per the
// t_f970a9f9 ruling; nothing here feeds it.
//
// Double-count safety (per the plan):
//   * signups — counted from referral_attributions, whose invitee_id is
//     UNIQUE (first-touch-wins, ON CONFLICT DO NOTHING): one row per
//     invitee is structural. The best-effort referral_signup event mirror
//     is deliberately NOT the signup source.
//   * landings — referral_landing events are append-only (a user may land
//     repeatedly); the funnel dedupes to DISTINCT users per week bucket.
//   * shares — best-effort by design (ad-blocker loss tolerated), counted
//     as events, never deduped.

export interface ReferralFunnelWeek {
  /** Monday-start week bucket, "YYYY-MM-DD". */
  week: string;
  /** share_initiated events. */
  shares: number;
  /** share_completed events. */
  sharesCompleted: number;
  /** DISTINCT users with a referral_landing event (deduped per week). */
  landings: number;
  /** DISTINCT invitees attributed (referral_attributions rows). */
  signups: number;
}

export interface ReferralFunnelCodeRow {
  code: string;
  shares: number;
  landings: number;
  signups: number;
}

export interface ReferralFunnelChannelRow {
  channel: string;
  initiated: number;
  completed: number;
}

export interface ReferralFunnel {
  windowDays: number;
  totals: { shares: number; landings: number; signups: number; codesMinted: number };
  weeks: ReferralFunnelWeek[];
  /** Sorted signups desc, then landings desc, then code asc. */
  codes: ReferralFunnelCodeRow[];
  /** Sorted initiated desc, then completed desc. */
  channels: ReferralFunnelChannelRow[];
}

interface ReferralEventRow {
  user_id: string;
  event_type: string;
  event_data: Record<string, unknown> | null;
  created_at: string;
}

interface ReferralAttributionRow {
  code: string;
  invitee_id: string;
  attributed_at: string;
}

interface ReferralCodeRow {
  code: string;
  created_at: string;
}

/** Event types the funnel reads from user_events (signup comes from
 * referral_attributions — the structural source, not the event mirror). */
export const REFERRAL_FUNNEL_EVENT_TYPES = ["share_initiated", "share_completed", "referral_landing"] as const;

/** Monday-start week key ("YYYY-MM-DD") for a timestamp, UTC-deterministic. */
export function referralWeekStart(iso: string): string {
  const d = new Date(iso);
  const x = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const daysFromMonday = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - daysFromMonday);
  return x.toISOString().slice(0, 10);
}

function eventRef(row: ReferralEventRow): string | null {
  const ref = row.event_data?.ref;
  return typeof ref === "string" && ref.length > 0 ? ref : null;
}

function eventString(row: ReferralEventRow, key: string): string | null {
  const value = row.event_data?.[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Pure aggregation — the unit tests drive this directly with fixture rows.
 * See the section header for the double-count-safety rules.
 */
export function aggregateReferralFunnel(
  events: ReferralEventRow[],
  attributions: ReferralAttributionRow[],
  codes: ReferralCodeRow[],
  windowDays: number,
): ReferralFunnel {
  const weeks = new Map<
    string,
    { shares: number; sharesCompleted: number; landingUsers: Set<string>; signupInvitees: Set<string> }
  >();
  const weekBucket = (iso: string) => {
    const key = referralWeekStart(iso);
    let bucket = weeks.get(key);
    if (!bucket) {
      bucket = { shares: 0, sharesCompleted: 0, landingUsers: new Set(), signupInvitees: new Set() };
      weeks.set(key, bucket);
    }
    return bucket;
  };

  let shares = 0;
  const codeShares = new Map<string, number>();
  const codeLandingUsers = new Map<string, Set<string>>();
  const channelInitiated = new Map<string, number>();
  const channelCompleted = new Map<string, number>();

  for (const row of events) {
    const bucket = weekBucket(row.created_at);
    const ref = eventRef(row);
    if (row.event_type === "share_initiated") {
      shares++;
      bucket.shares++;
      if (ref) codeShares.set(ref, (codeShares.get(ref) ?? 0) + 1);
      const hint = eventString(row, "channel_hint") ?? "unknown";
      channelInitiated.set(hint, (channelInitiated.get(hint) ?? 0) + 1);
    } else if (row.event_type === "share_completed") {
      bucket.sharesCompleted++;
      const channel = eventString(row, "channel") ?? "unknown";
      channelCompleted.set(channel, (channelCompleted.get(channel) ?? 0) + 1);
    } else if (row.event_type === "referral_landing") {
      // Append-only events → dedup to distinct users per week bucket.
      bucket.landingUsers.add(row.user_id);
      if (ref) {
        let users = codeLandingUsers.get(ref);
        if (!users) {
          users = new Set();
          codeLandingUsers.set(ref, users);
        }
        users.add(row.user_id);
      }
    }
  }

  // Signups come from the attribution table: invitee_id UNIQUE makes one
  // row per invitee structural; the Set states the per-invitee uniqueness.
  const codeSignups = new Map<string, Set<string>>();
  for (const row of attributions) {
    weekBucket(row.attributed_at).signupInvitees.add(row.invitee_id);
    let invitees = codeSignups.get(row.code);
    if (!invitees) {
      invitees = new Set();
      codeSignups.set(row.code, invitees);
    }
    invitees.add(row.invitee_id);
  }

  const weekRows: ReferralFunnelWeek[] = [...weeks.entries()]
    .map(([week, b]) => ({
      week,
      shares: b.shares,
      sharesCompleted: b.sharesCompleted,
      landings: b.landingUsers.size,
      signups: b.signupInvitees.size,
    }))
    .sort((a, b) => a.week.localeCompare(b.week));

  const allCodes = new Set<string>([
    ...codeShares.keys(),
    ...codeLandingUsers.keys(),
    ...codeSignups.keys(),
    ...codes.map((c) => c.code),
  ]);
  const codeRows: ReferralFunnelCodeRow[] = [...allCodes]
    .map((code) => ({
      code,
      shares: codeShares.get(code) ?? 0,
      landings: codeLandingUsers.get(code)?.size ?? 0,
      signups: codeSignups.get(code)?.size ?? 0,
    }))
    .sort((a, b) => b.signups - a.signups || b.landings - a.landings || a.code.localeCompare(b.code));

  const channelNames = new Set<string>([...channelInitiated.keys(), ...channelCompleted.keys()]);
  const channelRows: ReferralFunnelChannelRow[] = [...channelNames]
    .map((channel) => ({
      channel,
      initiated: channelInitiated.get(channel) ?? 0,
      completed: channelCompleted.get(channel) ?? 0,
    }))
    .sort((a, b) => b.initiated - a.initiated || b.completed - a.completed);

  const totalLandings = weekRows.reduce((sum, w) => sum + w.landings, 0);

  return {
    windowDays,
    totals: {
      shares,
      landings: totalLandings,
      signups: attributions.length,
      codesMinted: codes.length,
    },
    weeks: weekRows,
    codes: codeRows,
    channels: channelRows,
  };
}

/**
 * Referral growth funnel for the admin analytics area.
 *
 * Admin client (service role) by design — owner-read RLS cannot aggregate
 * across users. Bounded pagination on user_events (PostgREST caps a single
 * select at 1000 rows); a 50-page ceiling keeps a runaway window bounded —
 * the funnel is a dashboard, not an export.
 */
export async function getReferralFunnel(windowDays = 90): Promise<ServerActionResult<ReferralFunnel>> {
  const guard = await guardAdmin();
  if (!guard.ok) {
    return serverActionError(guard.error, "FORBIDDEN");
  }
  try {
    const supabase = createAdminClient();
    const since = new Date(Date.now() - windowDays * 86_400_000).toISOString();
    const PAGE = 1000;
    const MAX_PAGES = 50;

    const fetchPaged = async <T>(
      build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
    ): Promise<T[]> => {
      const all: T[] = [];
      for (let page = 0; page < MAX_PAGES; page++) {
        const { data, error } = await build(page * PAGE, page * PAGE + PAGE - 1);
        if (error) throw new Error(error.message);
        const rows = data ?? [];
        all.push(...(rows as T[]));
        if (rows.length < PAGE) return all;
      }
      return all;
    };

    const [events, attributionsRes, codesRes] = await Promise.all([
      fetchPaged<ReferralEventRow>((from, to) =>
        supabase
          .from("user_events")
          .select("user_id, event_type, event_data, created_at")
          .in("event_type", [...REFERRAL_FUNNEL_EVENT_TYPES])
          .gte("created_at", since)
          .order("created_at", { ascending: true })
          .range(from, to),
      ),
      supabase
        .from("referral_attributions")
        .select("code, invitee_id, attributed_at")
        .gte("attributed_at", since)
        .order("attributed_at", { ascending: true })
        .range(0, 9999),
      supabase
        .from("referral_codes")
        .select("code, created_at")
        .gte("created_at", since)
        .order("created_at", { ascending: true })
        .range(0, 9999),
    ]);

    if (attributionsRes.error) throw new Error(attributionsRes.error.message);
    if (codesRes.error) throw new Error(codesRes.error.message);

    return serverActionSuccess(
      aggregateReferralFunnel(events, attributionsRes.data ?? [], codesRes.data ?? [], windowDays),
    );
  } catch (error) {
    console.error("Failed to fetch referral funnel:", error);
    return serverActionError("Failed to fetch referral funnel", "DATABASE_ERROR");
  }
}

// ============================================================================
// Weekly Cohort Retention (backend t_4c54a967, migration 20261223000000)
// ============================================================================

export interface CohortRetentionState {
  cohortWeek: string;
  signups: number;
  firstClaims: number;
  firstClaimRate: number;
  baselineRate: number;
  baselineWeeks: number;
  minCohort: number;
}

/**
 * Minimum signup count before a week is evaluable for the retention surface.
 * Mirrors metrics.cohort_retention_min_cohort() from backend migration
 * 20261223000000 (provisional constant, service_role only). The metrics
 * schema is not PostgREST-exposed, so the web cannot read the constant
 * itself — keep this value in sync with the backend migration.
 */
const COHORT_RETENTION_MIN_COHORT = 5;

function toFiniteNumber(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Latest evaluable weekly cohort-retention state for the admin dashboard.
 *
 * Read path: the metrics schema is not PostgREST-exposed and
 * metrics.weekly_cohort_retention is service_role-only, so the read goes
 * through the public alert-state RPC cohort_retention_drop_state(p_min_cohort)
 * on the service-role client (house pattern, backend migration
 * 20261217121000). The RPC evaluates the 'all' cross-channel row only.
 *
 * The RPC is fail-open by design: zero rows when there is no evaluable week,
 * no baseline, or the latest evaluable week is stale (>2 weeks). That is a
 * legitimate "nothing to show" — null, not an error.
 */
export async function getCohortRetentionState(): Promise<ServerActionResult<CohortRetentionState | null>> {
  // Aggregate-only funnel data behind an admin-only surface; requireAdmin
  // throws for non-admins (same contract as the rest of this file).
  await requireAdmin();

  const supabase = createAdminClient();

  const { data, error } = await supabase.rpc("cohort_retention_drop_state", {
    p_min_cohort: COHORT_RETENTION_MIN_COHORT,
  });

  if (error) {
    return serverActionError("Analytics unavailable: cohort retention failed to load", "DATABASE_ERROR");
  }

  const rows = (data ?? []) as Array<Record<string, unknown>>;
  if (rows.length === 0) {
    return serverActionSuccess(null);
  }

  const row = rows[0];
  const cohortWeek = typeof row.cohort_week === "string" ? row.cohort_week : null;
  const signups = toFiniteNumber(row.signups);
  const firstClaims = toFiniteNumber(row.first_claims);
  const firstClaimRate = toFiniteNumber(row.first_claim_rate);
  const baselineRate = toFiniteNumber(row.baseline_rate);
  const baselineWeeks = toFiniteNumber(row.baseline_weeks);
  const minCohort = toFiniteNumber(row.min_cohort);

  if (cohortWeek === null || signups === null || firstClaims === null || firstClaimRate === null) {
    // The RPC contract (RETURNS TABLE, 7 fixed columns) was violated —
    // surface it instead of rendering a half-parsed row.
    return serverActionError("Analytics unavailable: cohort retention returned an unexpected row", "DATABASE_ERROR");
  }

  return serverActionSuccess({
    cohortWeek,
    signups,
    firstClaims,
    firstClaimRate,
    baselineRate: baselineRate ?? 0,
    baselineWeeks: baselineWeeks ?? 0,
    minCohort: minCohort ?? COHORT_RETENTION_MIN_COHORT,
  });
}
