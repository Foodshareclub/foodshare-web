import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import type { DailyActiveUsers, MonthlyGrowth, PostCreatedRow, ProfileCreatedRow } from "./types";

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
