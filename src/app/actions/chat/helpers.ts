/**
 * Chat Server Actions — shared helpers
 *
 * Plain (non-"use server") module: feature flags and the auth check are
 * internal to the chat actions and must never become server actions
 * themselves. Every action still calls verifyAuth() itself, exactly
 * as in the original monolith.
 */

import { createClient } from "@/lib/supabase/server";

// Feature flags for Edge Function migration
export const USE_EDGE_FUNCTIONS = process.env.USE_EDGE_FUNCTIONS_FOR_CHAT === "true";
export const USE_EDGE_FUNCTIONS_FOR_REVIEWS = process.env.USE_EDGE_FUNCTIONS_FOR_REVIEWS === "true";

export async function verifyAuth() {
  const supabase = await createClient();

  const {
    data: { user },
    error: userError,
  } = await supabase.auth.getUser();

  if (userError || !user) {
    return { error: "You must be logged in", supabase: null, user: null };
  }

  return { error: null, supabase, user };
}
