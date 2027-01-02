"use server";

import { trackEvent } from "@/app/actions/analytics";
import { invalidatePostActivityCaches, invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { sendExchangeCompletionEmail } from "@/lib/email/exchange-completion";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { verifyAuth } from "./helpers";
import { z } from "zod";

/**
 * Mark a food exchange as complete and notify both parties
 */
export async function completeExchange(roomId: string): Promise<ServerActionResult<void>> {
  try {
    if (!roomId || !z.string().uuid().safeParse(roomId).success) {
      return serverActionError("Invalid room ID", "VALIDATION_ERROR");
    }

    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    // Get room with all details
    const { data: room, error: roomError } = await supabase
      .from("rooms")
      .select(
        `
        id, sharer, requester, post_id, post_arranged_to,
        posts:post_id (id, post_name, images),
        sharer_profile:sharer (id, first_name, second_name, email),
        requester_profile:requester (id, first_name, second_name, email)
      `,
      )
      .eq("id", roomId)
      .single();

    if (roomError || !room) {
      return serverActionError("Chat room not found", "NOT_FOUND");
    }

    // Verify user is a participant
    if (room.sharer !== user.id && room.requester !== user.id) {
      return serverActionError("You are not a participant in this chat", "FORBIDDEN");
    }

    // Verify request was accepted first
    if (!room.post_arranged_to) {
      return serverActionError("Request must be accepted before completing", "VALIDATION_ERROR");
    }

    const postData = room.posts as
      | { id: number; post_name: string; images: string[] }[]
      | { id: number; post_name: string; images: string[] }
      | null;
    const post = Array.isArray(postData) ? postData[0] : postData;

    type ProfileType = { id: string; first_name: string; second_name: string; email: string };
    const sharerData = room.sharer_profile as ProfileType[] | ProfileType | null;
    const sharerProfile = Array.isArray(sharerData) ? sharerData[0] : sharerData;

    const requesterData = room.requester_profile as ProfileType[] | ProfileType | null;
    const requesterProfile = Array.isArray(requesterData) ? requesterData[0] : requesterData;

    // Mark post as arranged/completed
    if (post) {
      await supabase.from("posts").update({ is_arranged: true }).eq("id", post.id);
    }

    // Send completion message
    const completionMessage =
      "✅ Exchange Complete! Thank you for sharing food and reducing waste. Consider leaving a review to help build trust in the community!";

    await supabase.from("room_participants").insert({
      room_id: roomId,
      profile_id: user.id,
      text: completionMessage,
    });

    // Update room
    await supabase
      .from("rooms")
      .update({
        last_message: completionMessage,
        last_message_sent_by: user.id,
        last_message_seen_by: user.id,
        last_message_time: new Date().toISOString(),
      })
      .eq("id", roomId);

    // Send completion emails to both parties. Recipients are read from the room
    // row above (already verified as the caller's own room), not from arguments.
    if (sharerProfile?.email && requesterProfile?.email && post) {
      const [sharerEmail, requesterEmail] = await Promise.all([
        sendExchangeCompletionEmail({
          to: sharerProfile.email,
          recipientName: sharerProfile.first_name,
          otherPartyName: `${requesterProfile.first_name} ${requesterProfile.second_name}`,
          itemName: post.post_name,
          role: "sharer",
          roomId,
        }),
        sendExchangeCompletionEmail({
          to: requesterProfile.email,
          recipientName: requesterProfile.first_name,
          otherPartyName: `${sharerProfile.first_name} ${sharerProfile.second_name}`,
          itemName: post.post_name,
          role: "requester",
          roomId,
        }),
      ]);

      // Best-effort: a delivery failure must not fail the completion itself.
      if (!sharerEmail.success || !requesterEmail.success) {
        logger.warn("Some exchange completion emails failed", {
          roomId,
          sharer: sharerEmail.success ? "sent" : sharerEmail.reason,
          requester: requesterEmail.success ? "sent" : requesterEmail.reason,
        });
      }
    }

    // Invalidate caches
    invalidateTag(CACHE_TAGS.CHATS);
    invalidateTag(CACHE_TAGS.CHAT(roomId));
    if (post) {
      invalidateTag(CACHE_TAGS.PRODUCTS);
      invalidatePostActivityCaches(post.id, user.id);
    }

    // Track analytics
    await trackEvent("Food Exchange Completed", {
      roomId,
      postId: post?.id,
      sharerId: room.sharer,
      requesterId: room.requester,
      completedBy: user.id,
    });

    return successVoid();
  } catch (error) {
    console.error("Failed to complete exchange:", error);
    return serverActionError("Failed to complete exchange", "UNKNOWN_ERROR");
  }
}
