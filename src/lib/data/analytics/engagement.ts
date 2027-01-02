import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import type {
  FunnelStep,
  HourlyActivity,
  PostCreatedRow,
  ProfileCreatedRow,
  RetentionCohort,
  TopSharer,
} from "./types";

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
