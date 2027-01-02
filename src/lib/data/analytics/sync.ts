import { serverActionError, serverActionSuccess } from "@/lib/errors";
import type { ServerActionResult } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import type { SyncStatus } from "./types";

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
