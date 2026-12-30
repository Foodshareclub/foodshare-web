"use server";

import { invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { verifyAuth } from "./helpers";
import { z } from "zod";

/**
 * Delete a chat room (soft delete by archiving)
 */
export async function archiveChatRoom(roomId: string): Promise<ServerActionResult<void>> {
  try {
    // Validate ID
    if (!roomId || !z.string().uuid().safeParse(roomId).success) {
      return serverActionError("Invalid room ID", "VALIDATION_ERROR");
    }

    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    // Verify user is part of the room
    const { data: room } = await supabase.from("rooms").select("sharer,requester").eq("id", roomId).single();

    if (!room) {
      return serverActionError("Chat room not found", "NOT_FOUND");
    }

    if (room.sharer !== user.id && room.requester !== user.id) {
      return serverActionError("You are not part of this chat", "FORBIDDEN");
    }

    const { error } = await supabase
      .from("rooms")
      .update({ is_archived: true, archived_at: new Date().toISOString() })
      .eq("id", roomId);

    if (error) {
      console.error("Failed to archive room:", error);
      return serverActionError(error.message, "DATABASE_ERROR");
    }

    invalidateTag(CACHE_TAGS.CHATS);
    invalidateTag(CACHE_TAGS.CHAT(roomId));

    return successVoid();
  } catch (error) {
    console.error("Failed to archive room:", error);
    return serverActionError("Failed to archive chat room", "UNKNOWN_ERROR");
  }
}
