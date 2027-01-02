"use server";

import { invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { verifyAuth } from "./helpers";
import { z } from "zod";

/**
 * Mark food chat room as read
 */
export async function markFoodChatAsRead(roomId: string): Promise<ServerActionResult<void>> {
  try {
    // Validate ID
    if (!roomId || !z.string().uuid().safeParse(roomId).success) {
      return serverActionError("Invalid room ID", "VALIDATION_ERROR");
    }

    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    const { error } = await supabase.from("rooms").update({ last_message_seen_by: user.id }).eq("id", roomId);

    if (error) {
      console.error("Failed to mark as read:", error);
      return serverActionError(error.message, "DATABASE_ERROR");
    }

    invalidateTag(CACHE_TAGS.CHATS);
    invalidateTag(CACHE_TAGS.CHAT(roomId));

    return successVoid();
  } catch (error) {
    console.error("Failed to mark as read:", error);
    return serverActionError("Failed to mark as read", "UNKNOWN_ERROR");
  }
}
