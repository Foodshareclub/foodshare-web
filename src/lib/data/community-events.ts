/**
 * Community events data layer (t_34fb71eb).
 *
 * Read surface for the volunteer-coordination feed. The RPC is SECURITY
 * DEFINER on the backend (migration 20261218010000): it returns going-counts
 * and the caller's own RSVP response alongside the event rows, which the
 * RLS-scoped tables cannot express on their own. Writes go through the
 * server actions in `src/app/actions/events.ts` under the caller's session.
 *
 * CHECK-constrained columns generate as plain strings in database.types.ts
 * (no PG enums), so the unions below mirror the migration's CHECK lists.
 */

import { cacheLife, cacheTag } from "next/cache";

import { createCachedClient } from "@/lib/supabase/server";
import { CACHE_TAGS } from "./cache-keys";

export type CommunityEventType = "volunteer_shift" | "pickup_window" | "other";
export type EventRsvpResponse = "going" | "not_going" | "waitlist";
export type EventStatus = "scheduled" | "cancelled" | "completed";

export interface CommunityEventFeedRow {
  id: string;
  organization_id: string;
  created_by: string;
  title: string;
  description: string | null;
  event_type: CommunityEventType;
  location_name: string | null;
  address: string | null;
  latitude: number | null;
  longitude: number | null;
  starts_at: string;
  ends_at: string | null;
  capacity: number | null;
  status: EventStatus;
  created_at: string;
  updated_at: string;
  going_count: number;
  my_response: EventRsvpResponse | null;
}

export interface CommunityEventsFeedResult {
  events: CommunityEventFeedRow[];
  error: string | null;
}

/**
 * Feed read for the /events page. Org-scoped when an org is given; otherwise
 * every event the caller can see. Cancelled events are excluded server-side.
 *
 * Cached ('use cache'): the feed is public and user-independent — the RPC's
 * my_response column is null on the anon client. The user-scoped companion
 * read (getManageableOrganizations) stays outside the cache on purpose.
 */
export async function getCommunityEventsFeed(opts?: {
  organizationId?: string;
  eventType?: CommunityEventType;
  limit?: number;
}): Promise<CommunityEventsFeedResult> {
  "use cache";
  cacheLife("community-events");
  cacheTag(CACHE_TAGS.COMMUNITY_EVENTS);

  const supabase = await createCachedClient();
  const { data, error } = await supabase.rpc("get_community_events_feed", {
    p_organization_id: opts?.organizationId ?? null,
    p_event_type: opts?.eventType ?? null,
    p_limit: opts?.limit ?? 50,
  });
  if (error) {
    return { events: [], error: error.message };
  }
  return { events: (data ?? []) as CommunityEventFeedRow[], error: null };
}

/**
 * Orgs the signed-in user may publish events for: owner/admin memberships.
 * Mirrors the events RLS write policy (organization_members role check), so
 * the create form only renders where the insert would actually succeed.
 */
export async function getManageableOrganizations(): Promise<{ id: string; name: string }[]> {
  const { createClient } = await import("@/lib/supabase/server");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return [];

  const { data, error } = await supabase
    .from("organization_members")
    .select("organization_id, organizations(id, name)")
    .eq("user_id", user.id)
    .in("role", ["owner", "admin"]);
  if (error || !data) return [];

  const orgs = new Map<string, string>();
  for (const row of data as unknown as {
    organization_id: string;
    organizations: { id: string; name: string } | { id: string; name: string }[] | null;
  }[]) {
    const org = Array.isArray(row.organizations) ? row.organizations[0] : row.organizations;
    if (org) orgs.set(org.id, org.name);
  }
  return [...orgs.entries()].map(([id, name]) => ({ id, name }));
}
