import { requireAdmin } from "@/lib/data/admin-check";
import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import type { AnalyticsSummary, PostEngagementTotals } from "./types";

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
