"use server";

import { sendMessageAPI } from "@/lib/api/chat";
import { invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { type ServerActionResult, serverActionError, successVoid } from "@/lib/errors";
import { USE_EDGE_FUNCTIONS, verifyAuth } from "./helpers";
import { SendMessageSchema } from "./schemas";

/**
 * Send a message in a food sharing chat room
 *
 * Routes to Edge Function when USE_EDGE_FUNCTIONS_FOR_CHAT is enabled.
 */
export async function sendFoodChatMessage(formData: FormData): Promise<ServerActionResult<void>> {
  try {
    const { supabase, user, error: authError } = await verifyAuth();
    if (authError || !supabase || !user) {
      return serverActionError(authError || "Not authenticated", "UNAUTHORIZED");
    }

    // Parse and validate form data
    const rawData = {
      roomId: formData.get("roomId") as string,
      text: formData.get("text") as string,
      image: formData.get("image") as string | null,
      clientMessageId: formData.get("clientMessageId") as string | null,
    };

    const validated = SendMessageSchema.safeParse(rawData);
    if (!validated.success) {
      const firstError = validated.error.issues[0];
      return serverActionError(firstError.message, "VALIDATION_ERROR");
    }

    // Use Edge Function when enabled
    if (USE_EDGE_FUNCTIONS) {
      const result = await sendMessageAPI({
        roomId: validated.data.roomId,
        text: validated.data.text,
        image: validated.data.image,
        clientMessageId: validated.data.clientMessageId ?? null,
      });

      if (result.success) {
        invalidateTag(CACHE_TAGS.CHATS);
        invalidateTag(CACHE_TAGS.CHAT(validated.data.roomId));
        invalidateTag(CACHE_TAGS.CHAT_MESSAGES(validated.data.roomId));
        invalidateTag(CACHE_TAGS.USER_NOTIFICATIONS(user.id));
      }

      return result.success ? successVoid() : serverActionError(result.error.message, result.error.code);
    }

    // Fallback: Direct Supabase path
    // Verify user is a participant in this room
    const { data: room, error: roomError } = await supabase
      .from("rooms")
      .select("sharer,requester")
      .eq("id", validated.data.roomId)
      .single();

    if (roomError || !room) {
      return serverActionError("Chat room not found", "NOT_FOUND");
    }

    if (room.sharer !== user.id && room.requester !== user.id) {
      return serverActionError("You are not a participant in this chat", "FORBIDDEN");
    }

    // Check rate limit (10 messages per minute per room)
    const oneMinuteAgo = new Date(Date.now() - 60000).toISOString();
    const { count: messageCount } = await supabase
      .from("room_participants")
      .select("*", { count: "exact", head: true })
      .eq("room_id", validated.data.roomId)
      .eq("profile_id", user.id)
      .gte("timestamp", oneMinuteAgo);

    if (messageCount && messageCount >= 10) {
      return serverActionError("Too many messages. Please wait a moment.", "RATE_LIMIT");
    }

    // Insert message. `client_message_id` is the idempotency key: the partial
    // unique index (room_id, profile_id, client_message_id) collapses a replay
    // of the same key to one row, and 23505 below maps that replay to success.
    const { error: messageError } = await supabase.from("room_participants").insert({
      room_id: validated.data.roomId,
      profile_id: user.id,
      text: validated.data.text.trim(),
      image: validated.data.image || null,
      client_message_id: validated.data.clientMessageId ?? null,
    });

    if (messageError) {
      if (messageError.code === "23505" && validated.data.clientMessageId) {
        // Idempotent ACK: the first attempt committed; the retry is a replay.
        return successVoid();
      }
      console.error("Failed to send message:", messageError);
      return serverActionError(messageError.message, "DATABASE_ERROR");
    }

    // Update room with last message info
    await supabase
      .from("rooms")
      .update({
        last_message: validated.data.text.trim(),
        last_message_sent_by: user.id,
        last_message_seen_by: user.id,
        last_message_time: new Date().toISOString(),
      })
      .eq("id", validated.data.roomId);

    // Invalidate cache
    invalidateTag(CACHE_TAGS.CHATS);
    invalidateTag(CACHE_TAGS.CHAT(validated.data.roomId));
    invalidateTag(CACHE_TAGS.CHAT_MESSAGES(validated.data.roomId));
    invalidateTag(CACHE_TAGS.USER_NOTIFICATIONS(user.id));

    return successVoid();
  } catch (error) {
    console.error("Failed to send message:", error);
    return serverActionError("Failed to send message", "UNKNOWN_ERROR");
  }
}
