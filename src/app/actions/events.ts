"use server";

/**
 * Community events mutations (t_34fb71eb).
 *
 * All writes run under the caller's session (createClient from
 * @/lib/supabase/server), so the backend RLS policies are the authority:
 * events writable by org owner/admins, RSVPs writable by the attendee only.
 * The pre-checks here exist for clear errors, not for security.
 */

import { revalidatePath } from "next/cache";

import { invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import type { CommunityEventType, EventRsvpResponse } from "@/lib/data/community-events";
import { createClient } from "@/lib/supabase/server";

export interface CreateEventInput {
  organizationId: string;
  title: string;
  description?: string;
  eventType: CommunityEventType;
  locationName?: string;
  address?: string;
  startsAt: string;
  endsAt?: string;
  capacity?: number;
}

export interface CreateEventResult {
  success: boolean;
  error?: string;
  eventId?: string;
}

export interface SetRsvpResult {
  success: boolean;
  error?: string;
}

const EVENT_TYPES: CommunityEventType[] = ["volunteer_shift", "pickup_window", "other"];
const RSVP_RESPONSES: EventRsvpResponse[] = ["going", "not_going", "waitlist"];

function isCommunityEventType(value: string): value is CommunityEventType {
  return EVENT_TYPES.includes(value as CommunityEventType);
}

function isEventRsvpResponse(value: string): value is EventRsvpResponse {
  return RSVP_RESPONSES.includes(value as EventRsvpResponse);
}

/**
 * Create an org event. RLS rejects non-owner/admin inserts; the membership
 * pre-check turns that into a readable error instead of a policy violation.
 */
export async function createCommunityEvent(input: CreateEventInput): Promise<CreateEventResult> {
  const title = input.title?.trim();
  if (!title) return { success: false, error: "title_required" };
  if (title.length > 200) return { success: false, error: "title_too_long" };
  if (!isCommunityEventType(input.eventType)) return { success: false, error: "invalid_type" };
  if (!input.organizationId || !input.startsAt) {
    return { success: false, error: "missing_fields" };
  }
  if (input.endsAt && input.endsAt <= input.startsAt) {
    return { success: false, error: "ends_before_starts" };
  }
  if (input.capacity !== undefined && input.capacity !== null && input.capacity <= 0) {
    return { success: false, error: "invalid_capacity" };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "not_authenticated" };

  const { data: membership, error: membershipError } = await supabase
    .from("organization_members")
    .select("role")
    .eq("organization_id", input.organizationId)
    .eq("user_id", user.id)
    .in("role", ["owner", "admin"])
    .maybeSingle();
  if (membershipError) return { success: false, error: "membership_check_failed" };
  if (!membership) return { success: false, error: "not_org_admin" };

  const { data: inserted, error: insertError } = await supabase
    .from("community_events")
    .insert({
      organization_id: input.organizationId,
      created_by: user.id,
      title,
      description: input.description?.trim() || null,
      event_type: input.eventType,
      location_name: input.locationName?.trim() || null,
      address: input.address?.trim() || null,
      starts_at: input.startsAt,
      ends_at: input.endsAt || null,
      capacity: input.capacity ?? null,
    })
    .select("id")
    .single();
  if (insertError) return { success: false, error: "insert_failed" };

  revalidatePath("/events");
  invalidateTag(CACHE_TAGS.COMMUNITY_EVENTS);
  return { success: true, eventId: inserted.id };
}

/**
 * Set or clear the caller's RSVP for an event. `response: null` deletes the
 * RSVP row (RLS: attendee-only writes; the unique (event_id, profile_id)
 * key makes the upsert idempotent).
 */
export async function setEventRsvp(eventId: string, response: EventRsvpResponse | null): Promise<SetRsvpResult> {
  if (!eventId) return { success: false, error: "missing_event" };
  if (response !== null && !isEventRsvpResponse(response)) {
    return { success: false, error: "invalid_response" };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { success: false, error: "not_authenticated" };

  if (response === null) {
    const { error } = await supabase.from("event_rsvps").delete().eq("event_id", eventId).eq("profile_id", user.id);
    if (error) return { success: false, error: "delete_failed" };
  } else {
    const { error } = await supabase
      .from("event_rsvps")
      .upsert({ event_id: eventId, profile_id: user.id, response }, { onConflict: "event_id,profile_id" });
    if (error) return { success: false, error: "upsert_failed" };
  }

  revalidatePath("/events");
  invalidateTag(CACHE_TAGS.COMMUNITY_EVENTS);
  return { success: true };
}
