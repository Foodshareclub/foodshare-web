"use server";

import { trackEvent } from "@/app/actions/analytics";
import { logPostArrangement } from "@/app/actions/post-activity";
import { invalidatePostActivityCaches, invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { type ServerActionResult, serverActionError } from "@/lib/errors";
import { verifyAuth } from "./helpers";
import { AcceptRequestSchema } from "./schemas";

/**
 * Accept a food request and share pickup address
 * Only the sharer can accept requests
 */
export async function acceptRequestAndShareAddress(roomId: string): Promise<ServerActionResult<{ address: string }>> {
  try {
    const validated = AcceptRequestSchema.safeParse({ roomId });
    if (!validated.success) {
      return serverActionError(validated.error.issues[0].message, "VALIDATION_ERROR");
    }

    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    // Get room with post details
    const { data: room, error: roomError } = await supabase
      .from("rooms")
      .select(
        `
        id, sharer, requester, post_id, post_arranged_to,
        posts:post_id (id, post_name, post_address, profile_id)
      `,
      )
      .eq("id", validated.data.roomId)
      .single();

    if (roomError || !room) {
      return serverActionError("Chat room not found", "NOT_FOUND");
    }

    // Verify user is the sharer
    if (room.sharer !== user.id) {
      return serverActionError("Only the food owner can accept requests", "FORBIDDEN");
    }

    // Check if already accepted
    if (room.post_arranged_to) {
      return serverActionError("This request has already been accepted", "CONFLICT");
    }

    const postData = room.posts as
      | { id: number; post_name: string; post_address: string; profile_id: string }[]
      | { id: number; post_name: string; post_address: string; profile_id: string }
      | null;
    const post = Array.isArray(postData) ? postData[0] : postData;
    if (!post) {
      return serverActionError("Post not found", "NOT_FOUND");
    }

    const pickupAddress = post.post_address || "Address not set - please contact the sharer";

    // Update room to mark as arranged
    const { error: updateError } = await supabase
      .from("rooms")
      .update({
        post_arranged_to: room.requester,
        post_arranged_at: new Date().toISOString(),
      })
      .eq("id", validated.data.roomId);

    if (updateError) {
      console.error("Failed to update room:", updateError);
      return serverActionError("Failed to accept request", "DATABASE_ERROR");
    }

    // Send address as a formatted message
    const addressMessage = `🎉 Request Accepted!\n\n📍 Pickup Address:\n${pickupAddress}\n\nPlease arrange a convenient time to collect "${post.post_name}". Thank you for sharing food!`;

    const { error: messageError } = await supabase.from("room_participants").insert({
      room_id: validated.data.roomId,
      profile_id: user.id,
      text: addressMessage,
    });

    if (messageError) {
      console.error("Failed to send address message:", messageError);
      // Don't fail the whole operation if message fails
    }

    // Update room with last message
    await supabase
      .from("rooms")
      .update({
        last_message: `${addressMessage.substring(0, 100)}...`,
        last_message_sent_by: user.id,
        last_message_seen_by: user.id,
        last_message_time: new Date().toISOString(),
      })
      .eq("id", validated.data.roomId);

    // Log the arrangement
    await logPostArrangement(post.id, room.requester, validated.data.roomId);

    // Invalidate caches
    invalidateTag(CACHE_TAGS.CHATS);
    invalidateTag(CACHE_TAGS.CHAT(validated.data.roomId));
    invalidateTag(CACHE_TAGS.CHAT_MESSAGES(validated.data.roomId));
    invalidatePostActivityCaches(post.id, user.id);

    // Track analytics
    await trackEvent("Food Request Accepted", {
      roomId: validated.data.roomId,
      postId: post.id,
      sharerId: user.id,
      requesterId: room.requester,
    });

    return {
      success: true,
      data: { address: pickupAddress },
    };
  } catch (error) {
    console.error("Failed to accept request:", error);
    return serverActionError("Failed to accept request", "UNKNOWN_ERROR");
  }
}
