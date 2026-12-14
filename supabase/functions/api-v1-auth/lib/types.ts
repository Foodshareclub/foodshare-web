/**
 * Auth API shared types
 */

import type { SupabaseClient } from "@supabase/supabase-js";

export interface AuthContext {
  supabase: SupabaseClient;
  requestId: string;
  corsHeaders: Record<string, string>;
  clientIp: string | null;
  /** The originating request — for headers the connection identity cannot
   *  carry (e.g. user-agent for the signup velocity device dimension). */
  request: Request;
}
