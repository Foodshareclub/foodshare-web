/**
 * Presence visibility gate (privacy).
 *
 * Reads the current user's `show_online_status` notification preference
 * ("Let others see when you are online", stored in
 * `profiles.notification_preferences`, DB default true). Presence is
 * Realtime-ephemeral: a user who does not `track()` on the presence channel
 * is invisible to everyone else on it, so gating the track/broadcast call
 * sites is the enforcement point for the opt-out.
 *
 * Semantics:
 * - preference missing/null -> visible (matches the DB COALESCE(..., true) default);
 * - preference explicitly false -> hidden;
 * - fetch error -> hidden (fail closed: an unreadable preference must never
 *   leak presence for a user who may have opted out).
 */
export async function fetchShowOnlineStatus(
  supabase: { from: (table: string) => unknown },
  userId: string,
): Promise<boolean> {
  try {
    const query = supabase.from("profiles") as {
      select: (cols: string) => {
        eq: (
          col: string,
          val: string,
        ) => {
          single: () => Promise<{
            data: { notification_preferences?: unknown } | null;
            error: unknown;
          }>;
        };
      };
    };
    const { data, error } = await query.select("notification_preferences").eq("id", userId).single();
    if (error || !data) return false;
    const prefs = data.notification_preferences as Record<string, unknown> | null | undefined;
    return prefs?.show_online_status !== false;
  } catch {
    return false;
  }
}
