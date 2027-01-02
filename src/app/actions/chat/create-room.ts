"use server";

import { trackEvent } from "@/app/actions/analytics";
import { logPostContact } from "@/app/actions/post-activity";
import { createRoomAPI } from "@/lib/api/chat";
import { invalidatePostActivityCaches, invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { type ServerActionResult, serverActionError } from "@/lib/errors";
import { USE_EDGE_FUNCTIONS, verifyAuth } from "./helpers";
import { CreateRoomSchema } from "./schemas";
import type { RoomResult } from "./types";

/**
 * Create a new food sharing chat room
 * Prevents users from chatting with themselves or requesting their own posts
 *
 * Routes to Edge Function when USE_EDGE_FUNCTIONS_FOR_CHAT is enabled.
 */
export async function createFoodChatRoom(postId: number, sharerId: string): Promise<ServerActionResult<RoomResult>> {
  try {
    // Validate inputs
    const validated = CreateRoomSchema.safeParse({ postId, sharerId });
    if (!validated.success) {
      const firstError = validated.error.issues[0];
      return serverActionError(firstError.message, "VALIDATION_ERROR");
    }

    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    // Prevent self-chat: user cannot chat with themselves
    if (user.id === validated.data.sharerId) {
      return serverActionError("You cannot chat with yourself about your own listing", "VALIDATION_ERROR");
    }

    // Use Edge Function when enabled
    if (USE_EDGE_FUNCTIONS) {
      const result = await createRoomAPI({
        postId: validated.data.postId,
        sharerId: validated.data.sharerId,
      });

      if (result.success) {
        invalidateTag(CACHE_TAGS.CHATS);
        invalidateTag(CACHE_TAGS.USER_NOTIFICATIONS(validated.data.sharerId));
        invalidatePostActivityCaches(validated.data.postId, user.id);

        // Log and track only for new rooms
        if (result.data.created) {
          await logPostContact(validated.data.postId, result.data.roomId, {
            sharer_id: validated.data.sharerId,
            requester_id: user.id,
          });

          await trackEvent("Food Requested", {
            postId: validated.data.postId,
            sharerId: validated.data.sharerId,
            requesterId: user.id,
            roomId: result.data.roomId,
            via: "edge-function",
          });
        }

        return { success: true, data: { roomId: result.data.roomId } };
      }

      return serverActionError(result.error.message, result.error.code);
    }

    // Fallback: Direct Supabase path
    // Verify the post belongs to the sharer (prevent requesting own posts)
    const { data: post } = await supabase.from("posts").select("profile_id").eq("id", validated.data.postId).single();

    if (post && post.profile_id === user.id) {
      return serverActionError("You cannot request your own listing", "VALIDATION_ERROR");
    }

    // Check if room already exists
    const { data: existingRoom } = await supabase
      .from("rooms")
      .select("id")
      .eq("post_id", validated.data.postId)
      .eq("sharer", validated.data.sharerId)
      .eq("requester", user.id)
      .single();

    if (existingRoom) {
      return {
        success: true,
        data: { roomId: existingRoom.id },
      };
    }

    // Create new room
    const { data: newRoom, error } = await supabase
      .from("rooms")
      .insert({
        post_id: validated.data.postId,
        sharer: validated.data.sharerId,
        requester: user.id,
        last_message: "",
        last_message_sent_by: user.id,
        last_message_seen_by: user.id,
      })
      .select("id")
      .single();

    if (error) {
      console.error("Failed to create room:", error);
      return serverActionError(error.message, "DATABASE_ERROR");
    }

    invalidateTag(CACHE_TAGS.CHATS);
    invalidateTag(CACHE_TAGS.USER_NOTIFICATIONS(validated.data.sharerId));
    invalidatePostActivityCaches(validated.data.postId, user.id);

    // Log post contact activity
    await logPostContact(validated.data.postId, newRoom.id, {
      sharer_id: validated.data.sharerId,
      requester_id: user.id,
    });

    // Track analytics
    await trackEvent("Food Requested", {
      postId: validated.data.postId,
      sharerId: validated.data.sharerId,
      requesterId: user.id,
      roomId: newRoom.id,
    });

    return {
      success: true,
      data: { roomId: newRoom.id },
    };
  } catch (error) {
    console.error("Failed to create room:", error);
    return serverActionError("Failed to create chat room", "UNKNOWN_ERROR");
  }
}
