"use server";

import { trackEvent } from "@/app/actions/analytics";
import { logPostArrangement } from "@/app/actions/post-activity";
import { invalidatePostActivityCaches, invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { verifyAuth } from "./helpers";
import { z } from "zod";

/**
 * Update a food sharing chat room
 */
export async function updateRoom(roomId: string, formData: FormData): Promise<ServerActionResult<void>> {
  try {
    // Validate ID
    if (!roomId || !z.string().uuid().safeParse(roomId).success) {
      return serverActionError("Invalid room ID", "VALIDATION_ERROR");
    }

    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    // `post_arranged_to` is the authorization input to the DB-side
    // deactivate_post / cancel_arrangement functions, so writing it is a
    // privilege action, not a chat edit. Only the sharer may set it — the same
    // rule `acceptRequestAndShareAddress` enforces. Without this check any
    // participant of any room could point an arrangement at an arbitrary UUID.
    const setsArrangement = formData.has("post_arranged_to");
    if (setsArrangement) {
      const { data: room, error: roomError } = await supabase
        .from("rooms")
        .select("sharer, requester, post_arranged_to")
        .eq("id", roomId)
        .single();

      if (roomError || !room) {
        return serverActionError("Chat room not found", "NOT_FOUND");
      }

      if (room.sharer !== user.id) {
        return serverActionError("Only the food owner can mark an exchange as arranged", "FORBIDDEN");
      }

      if (room.post_arranged_to) {
        return serverActionError("This request has already been accepted", "CONFLICT");
      }
    }

    // Build update object from form data
    const updateData: Record<string, unknown> = {};

    const postArrangedTo = formData.get("post_arranged_to");
    if (postArrangedTo) {
      const arrangedTo = z.string().uuid().safeParse(postArrangedTo);
      if (!arrangedTo.success) {
        return serverActionError("Invalid user ID", "VALIDATION_ERROR");
      }
      updateData.post_arranged_to = arrangedTo.data;
    }

    const postArrangedAt = formData.get("post_arranged_at");
    if (postArrangedAt) updateData.post_arranged_at = postArrangedAt;

    if (Object.keys(updateData).length === 0) {
      return serverActionError("No update data provided", "VALIDATION_ERROR");
    }

    const { error } = await supabase.from("rooms").update(updateData).eq("id", roomId);

    if (error) {
      console.error("Failed to update room:", error);
      return serverActionError(error.message, "DATABASE_ERROR");
    }

    invalidateTag(CACHE_TAGS.CHATS);
    invalidateTag(CACHE_TAGS.CHAT(roomId));

    // Track if food was arranged
    if (updateData.post_arranged_to) {
      // Get post_id from room for activity logging
      const { data: roomData } = await supabase.from("rooms").select("post_id").eq("id", roomId).single();

      if (roomData?.post_id) {
        await logPostArrangement(roomData.post_id, updateData.post_arranged_to as string, roomId);
        invalidatePostActivityCaches(roomData.post_id, user.id);
      }

      await trackEvent("Food Arranged", {
        roomId,
        arrangedTo: updateData.post_arranged_to,
      });
    }

    return successVoid();
  } catch (error) {
    console.error("Failed to update room:", error);
    return serverActionError("Failed to update room", "UNKNOWN_ERROR");
  }
}
