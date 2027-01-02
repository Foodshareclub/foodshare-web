/**
 * Chat Server Actions
 * Bleeding-edge implementation with:
 * - Zod schema validation
 * - Type-safe action results
 * - Proper auth checks
 * - Edge Function routing (when enabled)
 *
 * Barrel export for the per-action modules under ./chat/:
 * - send-message.ts: sendFoodChatMessage
 * - mark-read.ts: markFoodChatAsRead
 * - create-room.ts: createFoodChatRoom
 * - update-room.ts: updateRoom
 * - write-review.ts: writeReview
 * - accept-request.ts: acceptRequestAndShareAddress
 * - complete-exchange.ts: completeExchange
 * - archive-room.ts: archiveChatRoom
 */

export { sendFoodChatMessage } from "./send-message";
export { markFoodChatAsRead } from "./mark-read";
export { createFoodChatRoom } from "./create-room";
export { updateRoom } from "./update-room";
export { writeReview } from "./write-review";
export { acceptRequestAndShareAddress } from "./accept-request";
export { completeExchange } from "./complete-exchange";
export { archiveChatRoom } from "./archive-room";
export type { RoomResult } from "./types";
