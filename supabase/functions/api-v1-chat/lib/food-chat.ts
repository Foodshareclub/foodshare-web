/**
 * Food Sharing Chat Handlers
 *
 * Handlers for food sharing chat operations (list rooms, get room, create, send message,
 * accept/complete exchange, archive).
 * Uses `rooms` + `room_participants` tables for food sharing exchanges.
 */

import { positiveIntSchema, uuidSchema, z } from "../../_shared/schemas/common.ts";
import {
  created,
  type HandlerContext,
  noContent,
  ok,
  paginated,
} from "../../_shared/api-handler.ts";
import {
  AppError,
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { enforcePlayIntegrity } from "../../_shared/play-integrity.ts";
import { type AttestationSignal, enforceClaimFusion } from "../../_shared/claim-fusion.ts";
import { decryptMessage, encryptMessage } from "../../_shared/message-encryption.ts";
import {
  transformFoodMessage,
  transformFoodRoom,
  transformFoodRoomDetail,
} from "./transformers.ts";

// =============================================================================
// Schemas
// =============================================================================

export const foodCreateRoomSchema = z.object({
  postId: positiveIntSchema,
  sharerId: uuidSchema,
  initialMessage: z.string().max(5000).optional(),
});

export const foodSendMessageSchema = z.object({
  roomId: uuidSchema,
  text: z.string().min(1).max(5000),
  image: z.url().optional().nullable(),
  // Idempotency key (t_743b04fa): stable per logical message across the
  // client outbox's retries, so an ambiguous failure (insert committed,
  // response lost) collapses into one row via the partial unique index on
  // (room_id, profile_id, client_message_id). Optional: legacy clients and
  // server-generated sends keep NULL and are outside the index.
  clientMessageId: uuidSchema.optional(),
});

export const foodUpdateRoomSchema = z.object({
  action: z.enum(["accept", "complete", "archive"]),
});

export type FoodCreateRoomBody = z.infer<typeof foodCreateRoomSchema>;
export type FoodSendMessageBody = z.infer<typeof foodSendMessageSchema>;
export type FoodUpdateRoomBody = z.infer<typeof foodUpdateRoomSchema>;

// Query type matching listQuerySchema in index.ts
export type ListQuery = {
  roomId?: string;
  action?: "message";
  mode?: "food";
  cursor?: string;
  limit?: string;
  messagesBefore?: string;
  messagesAfter?: string;
  messageCursor?: string;
  messageDirection?: "before" | "after";
  offset?: string;
};

// =============================================================================
// Handlers
// =============================================================================

export async function foodListRooms(
  ctx: HandlerContext<unknown, ListQuery>,
): Promise<Response> {
  const { supabase, userId, query } = ctx;

  if (!userId) {
    throw new ValidationError("Authentication required");
  }

  const limit = Math.min(parseInt(query.limit || "20"), 50);
  const cursor = query.cursor;

  let roomsQuery = supabase
    .from("rooms")
    .select(
      `
      id, post_id, sharer, requester,
      last_message, last_message_sent_by, last_message_seen_by, last_message_time,
      post_arranged_to, sync_version,
      posts:post_id (id, post_name, images, post_type),
      sharer_profile:sharer (id, first_name, second_name, avatar_url),
      requester_profile:requester (id, first_name, second_name, avatar_url)
    `,
      { count: "exact" },
    )
    .or(`sharer.eq.${userId},requester.eq.${userId}`)
    .eq("is_archived", false)
    .order("last_message_time", { ascending: false, nullsFirst: false })
    .limit(limit + 1);

  if (cursor) {
    roomsQuery = roomsQuery.lt("last_message_time", cursor);
  }

  const { data: rooms, error, count } = await roomsQuery;

  if (error) {
    logger.error("Failed to list food rooms", new Error(error.message));
    throw error;
  }

  const items = rooms || [];
  const hasMore = items.length > limit;
  const resultItems = hasMore ? items.slice(0, -1) : items;

  // Decrypt last_message for each room
  const decryptedRooms = await Promise.all(
    resultItems.map(async (room) => {
      if (room.last_message && typeof room.last_message === "string") {
        return {
          ...room,
          last_message: await decryptMessage(room.last_message),
        };
      }
      return room;
    }),
  );

  return paginated(
    decryptedRooms.map((room) => transformFoodRoom(room, userId)),
    ctx,
    { offset: 0, limit, total: count || resultItems.length },
  );
}

export async function foodGetRoom(
  ctx: HandlerContext<unknown, ListQuery>,
): Promise<Response> {
  const { supabase, userId, query } = ctx;
  const roomId = query.roomId;

  if (!userId) throw new ValidationError("Authentication required");
  if (!roomId) throw new ValidationError("Room ID is required");

  const { data: room, error: roomError } = await supabase
    .from("rooms")
    .select(`
      id, post_id, sharer, requester,
      last_message, last_message_sent_by, last_message_seen_by, last_message_time,
      post_arranged_to, sync_version,
      posts:post_id (id, post_name, post_address, images, post_type, profile_id),
      sharer_profile:sharer (id, first_name, second_name, avatar_url, email),
      requester_profile:requester (id, first_name, second_name, avatar_url, email)
    `)
    .eq("id", roomId)
    .single();

  if (roomError || !room) throw new NotFoundError("Room", roomId);
  if (room.sharer !== userId && room.requester !== userId) {
    throw new AuthorizationError("You are not a participant in this chat");
  }

  const requestedLimit = Number(query.limit ?? "50");
  const offset = Number(query.offset ?? "0");
  if (
    !Number.isInteger(requestedLimit) || requestedLimit < 1 || !Number.isSafeInteger(offset) ||
    offset < 0
  ) {
    throw new ValidationError("Invalid message pagination");
  }
  const messageLimit = Math.min(requestedLimit, 100);
  const ascending = query.messageDirection === "after" || !!query.messagesAfter;
  let messageQuery = supabase
    .from("room_participants")
    .select(`
      id, room_id, profile_id, text, image, timestamp,
      sender:profile_id (id, first_name, second_name, avatar_url)
    `)
    .eq("room_id", roomId);

  if (query.messageCursor) {
    // Resolve the boundary inside this authorized room. Keep database timestamp
    // precision and use the ID to disambiguate simultaneous messages.
    const cursorId = uuidSchema.parse(query.messageCursor);
    const { data: anchor, error: anchorError } = await supabase
      .from("room_participants")
      .select("id,timestamp")
      .eq("room_id", roomId)
      .eq("id", cursorId)
      .single();
    if (anchorError || !anchor) throw new ValidationError("Message cursor unavailable");
    const timestamp = z.iso.datetime({ offset: true }).parse(anchor.timestamp);
    const comparison = ascending ? "gt" : "lt";
    messageQuery = messageQuery.or(
      `timestamp.${comparison}.${timestamp},and(timestamp.eq.${timestamp},id.${comparison}.${cursorId})`,
    );
  } else if (query.messagesBefore) {
    const timestamp = z.iso.datetime({ offset: true }).parse(query.messagesBefore);
    messageQuery = messageQuery.lt("timestamp", timestamp);
  } else if (query.messagesAfter) {
    const timestamp = z.iso.datetime({ offset: true }).parse(query.messagesAfter);
    messageQuery = messageQuery.gt("timestamp", timestamp);
  }
  const { data: page, error: messagesError } = await messageQuery
    .order("timestamp", { ascending })
    .order("id", { ascending })
    .range(offset, offset + messageLimit - 1);
  // Fetch newest first for a bounded initial page; display oldest first.
  const messages = ascending ? page : page?.slice().reverse();

  if (messagesError) {
    logger.error("Failed to fetch messages", new Error(messagesError.message));
    throw messagesError;
  }

  await supabase
    .from("rooms")
    .update({ last_message_seen_by: userId })
    .eq("id", roomId);

  // Decrypt message text and room last_message
  const decryptedMessages = await Promise.all(
    (messages || []).map(async (msg) => {
      if (msg.text && typeof msg.text === "string") {
        return { ...msg, text: await decryptMessage(msg.text) };
      }
      return msg;
    }),
  );

  const decryptedRoom = room.last_message && typeof room.last_message === "string"
    ? { ...room, last_message: await decryptMessage(room.last_message) }
    : room;

  return ok({
    room: transformFoodRoomDetail(decryptedRoom, userId),
    messages: decryptedMessages.map(transformFoodMessage),
  }, ctx);
}

export async function foodCreateRoom(
  ctx: HandlerContext<FoodCreateRoomBody>,
): Promise<Response> {
  const { supabase, userId, body } = ctx;

  if (!userId) throw new ValidationError("Authentication required");
  if (userId === body.sharerId) {
    throw new ValidationError(
      "You cannot chat with yourself about your own listing",
    );
  }

  // t_0eb37326: claiming a listing (creating the food request room) is a
  // high-risk action. Declaring Android clients must carry a Play Integrity
  // verdict (fail-closed under enforce; see docs/play-integrity.md).
  // t_8b70ac9c: the verdict outcome feeds the claim-fusion gate below —
  // attestation alone never blocks here; it is one signal among several.
  const piOutcome = await enforcePlayIntegrity(ctx.headers, "claim", userId);
  const attestationSignal: AttestationSignal = piOutcome.reason.startsWith("verified")
    ? "verified"
    : piOutcome.reason.startsWith("not-declared")
    ? "not-declared"
    : piOutcome.reason.startsWith("mode-off")
    ? "mode-off"
    : "failed";

  const { data: post, error: postError } = await supabase
    .from("posts")
    .select("id,profile_id,post_name")
    .eq("id", body.postId)
    .single();

  if (postError || !post) {
    throw new NotFoundError("Post", body.postId.toString());
  }
  if (post.profile_id === userId) {
    throw new ValidationError("You cannot request your own listing");
  }

  // Minors contact gate (t_32532cdb): rooms are age-band separated. The DB
  // enforces the same rule via a RESTRICTIVE policy on rooms INSERT; this gate
  // fails closed with a clean 403 before the insert attempt. A verification
  // error (RPC unavailable) is also a refusal — an unverifiable pair is not a
  // contactable pair.
  const { data: contactCompatible, error: contactCheckError } = await supabase.rpc(
    "profiles_contact_compatible",
    { p_a: body.sharerId, p_b: userId },
  );
  if (contactCheckError) {
    logger.error("Contact-compatibility check failed", contactCheckError);
    throw new AppError(
      "This conversation is not available right now",
      "MINORS_CONTACT_CHECK_FAILED",
      503,
    );
  }
  if (!contactCompatible) {
    throw new AppError(
      "This conversation is not available: FoodShare keeps member contacts age-band separated",
      "MINORS_CONTACT_BLOCKED",
      403,
    );
  }

  const { data: existingRoom } = await supabase
    .from("rooms")
    .select("id")
    .eq("post_id", body.postId)
    .eq("sharer", body.sharerId)
    .eq("requester", userId)
    .single();

  if (existingRoom) return ok({ roomId: existingRoom.id, created: false }, ctx);

  // t_8b70ac9c: abuse-signal fusion — the attestation verdict (above) fused
  // with behaviour signals (claim velocity, sharer breadth, account age,
  // prior denials, spam reports) gates claim spam. Shadow mode measures;
  // enforce refuses with appeal guidance (see docs/claim-fusion.md).
  await enforceClaimFusion(userId, body.postId, body.sharerId, attestationSignal);

  // Encrypt initial message for storage
  const encryptedInitialMessage = body.initialMessage
    ? await encryptMessage(body.initialMessage)
    : "";
  const encryptedPreview = body.initialMessage
    ? await encryptMessage(body.initialMessage.substring(0, 200))
    : "";

  const { data: newRoom, error: createError } = await supabase
    .from("rooms")
    .insert({
      post_id: body.postId,
      sharer: body.sharerId,
      requester: userId,
      last_message: encryptedPreview,
      last_message_sent_by: userId,
      last_message_seen_by: userId,
      last_message_time: new Date().toISOString(),
    })
    .select("id")
    .single();

  if (createError) {
    logger.error("Failed to create food room", new Error(createError.message));
    throw createError;
  }

  if (body.initialMessage) {
    await supabase.from("room_participants").insert({
      room_id: newRoom.id,
      profile_id: userId,
      text: encryptedInitialMessage,
    });
  }

  logger.info("Food chat room created", {
    roomId: newRoom.id,
    postId: body.postId,
    sharerId: body.sharerId,
    requesterId: userId,
  });

  return created({ roomId: newRoom.id, created: true }, ctx);
}

export async function foodSendMessage(
  ctx: HandlerContext<FoodSendMessageBody>,
): Promise<Response> {
  const { supabase, userId, body } = ctx;

  if (!userId) throw new ValidationError("Authentication required");

  const { data: room, error: roomError } = await supabase
    .from("rooms")
    .select("id,sharer,requester")
    .eq("id", body.roomId)
    .single();

  if (roomError || !room) throw new NotFoundError("Room", body.roomId);
  if (room.sharer !== userId && room.requester !== userId) {
    throw new AuthorizationError("You are not a participant in this chat");
  }

  // Encrypt message text for storage
  const plaintext = body.text.trim();
  const encryptedText = await encryptMessage(plaintext);
  const encryptedPreview = await encryptMessage(plaintext.substring(0, 200));

  const { data: message, error: messageError } = await supabase
    .from("room_participants")
    .insert({
      room_id: body.roomId,
      profile_id: userId,
      text: encryptedText,
      image: body.image || "",
      ...(body.clientMessageId ? { client_message_id: body.clientMessageId } : {}),
    })
    .select("id,room_id,profile_id,text,image,timestamp")
    .single();

  if (messageError) {
    // Idempotent ACK (t_743b04fa): the partial unique index on
    // (room_id, profile_id, client_message_id) rejected this insert because an
    // earlier attempt with the same key already committed — the ambiguous
    // "insert committed, response lost" window the client outbox retries
    // through. Re-read the stored row and ACK with it. The room's
    // last_message was already updated by that first attempt, so no further
    // writes happen on this path.
    if (messageError.code === "23505" && body.clientMessageId) {
      const { data: existing, error: existingError } = await supabase
        .from("room_participants")
        .select("id,room_id,profile_id,text,image,timestamp")
        .eq("room_id", body.roomId)
        .eq("profile_id", userId)
        .eq("client_message_id", body.clientMessageId)
        .single();
      if (!existingError && existing) {
        logger.info("Food message duplicate suppressed (idempotent ACK)", {
          messageId: existing.id,
          roomId: body.roomId,
          userId,
        });
        const decryptedMessage = { ...existing, text: await decryptMessage(existing.text) };
        return ok(transformFoodMessage(decryptedMessage), ctx);
      }
    }
    logger.error("Failed to send message", new Error(messageError.message));
    throw messageError;
  }

  await supabase
    .from("rooms")
    .update({
      last_message: encryptedPreview,
      last_message_sent_by: userId,
      last_message_seen_by: userId,
      last_message_time: new Date().toISOString(),
    })
    .eq("id", body.roomId);

  logger.info("Food message sent", {
    messageId: message.id,
    roomId: body.roomId,
    userId,
  });

  // Return decrypted message to the sender
  const decryptedMessage = { ...message, text: plaintext };
  return created(transformFoodMessage(decryptedMessage), ctx);
}

export async function foodUpdateRoom(
  ctx: HandlerContext<FoodUpdateRoomBody, ListQuery>,
): Promise<Response> {
  const { supabase, userId, body, query } = ctx;
  const roomId = query.roomId;

  if (!userId) throw new ValidationError("Authentication required");
  if (!roomId) throw new ValidationError("Room ID is required");

  const { data: room, error: roomError } = await supabase
    .from("rooms")
    .select(`
      id, sharer, requester, post_arranged_to,
      posts:post_id (id, post_name, post_address)
    `)
    .eq("id", roomId)
    .single();

  if (roomError || !room) throw new NotFoundError("Room", roomId);
  if (room.sharer !== userId && room.requester !== userId) {
    throw new AuthorizationError("You are not a participant in this chat");
  }

  const post = Array.isArray(room.posts) ? room.posts[0] : room.posts;

  switch (body.action) {
    case "accept": {
      if (room.sharer !== userId) {
        throw new AuthorizationError("Only the food owner can accept requests");
      }
      if (room.post_arranged_to) {
        throw new ConflictError("This request has already been accepted");
      }

      const address = post?.post_address || "Address not set";
      const acceptMessage =
        `🎉 Request Accepted!\n\n📍 Pickup Address:\n${address}\n\nPlease arrange a time to collect "${
          post?.post_name || "the item"
        }".`;

      const encryptedAcceptMessage = await encryptMessage(acceptMessage);
      const encryptedAcceptPreview = await encryptMessage(
        acceptMessage.substring(0, 100) + "...",
      );

      await supabase
        .from("rooms")
        .update({
          post_arranged_to: room.requester,
          post_arranged_at: new Date().toISOString(),
        })
        .eq("id", roomId);

      await supabase.from("room_participants").insert({
        room_id: roomId,
        profile_id: userId,
        text: encryptedAcceptMessage,
      });

      await supabase
        .from("rooms")
        .update({
          last_message: encryptedAcceptPreview,
          last_message_sent_by: userId,
          last_message_seen_by: userId,
          last_message_time: new Date().toISOString(),
        })
        .eq("id", roomId);

      logger.info("Request accepted", { roomId, userId });
      return ok({ success: true, address }, ctx);
    }

    case "complete": {
      if (!room.post_arranged_to) {
        throw new ValidationError("Request must be accepted before completing");
      }

      const completeMessage = "✅ Exchange Complete! Thank you for sharing food.";
      const encryptedCompleteMessage = await encryptMessage(completeMessage);

      if (post) {
        await supabase.from("posts").update({ is_arranged: true }).eq(
          "id",
          post.id,
        );
      }

      await supabase.from("room_participants").insert({
        room_id: roomId,
        profile_id: userId,
        text: encryptedCompleteMessage,
      });

      await supabase
        .from("rooms")
        .update({
          last_message: encryptedCompleteMessage,
          last_message_sent_by: userId,
          last_message_seen_by: userId,
          last_message_time: new Date().toISOString(),
        })
        .eq("id", roomId);

      logger.info("Exchange completed", { roomId, userId });
      return ok({ success: true }, ctx);
    }

    case "archive": {
      await supabase
        .from("rooms")
        .update({ is_archived: true, archived_at: new Date().toISOString() })
        .eq("id", roomId);

      logger.info("Room archived", { roomId, userId });
      return ok({ success: true }, ctx);
    }

    default:
      throw new ValidationError(`Unknown action: ${body.action}`);
  }
}

export async function foodArchiveRoom(
  ctx: HandlerContext<unknown, ListQuery>,
): Promise<Response> {
  const { supabase, userId, query } = ctx;
  const roomId = query.roomId;

  if (!userId) throw new ValidationError("Authentication required");
  if (!roomId) throw new ValidationError("Room ID is required");

  const { data: room } = await supabase
    .from("rooms")
    .select("sharer,requester")
    .eq("id", roomId)
    .single();

  if (!room || (room.sharer !== userId && room.requester !== userId)) {
    throw new AuthorizationError("You are not a participant in this chat");
  }

  await supabase
    .from("rooms")
    .update({ is_archived: true, archived_at: new Date().toISOString() })
    .eq("id", roomId);

  logger.info("Room archived", { roomId, userId });
  return noContent(ctx);
}
