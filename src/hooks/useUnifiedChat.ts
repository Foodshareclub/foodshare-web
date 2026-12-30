"use client";

/**
 * Unified Chat Hook
 * Real-time subscriptions for food sharing chat system
 * Includes typing indicators, presence, and read receipts
 *
 * Thin facade composing the focused sub-hooks under `./useUnifiedChat/`:
 * `useChatMessages` (delivery + degraded-mode polling), `useChatPresence`
 * (presence/typing-receive + privacy gate), and `useChatSending`
 * (typing/read outbound). The reconnect lifecycle they share lives in
 * `./useUnifiedChat/connection.ts`. Public signature and return shape are
 * unchanged from the original single-file hook.
 */

import { useChatMessages, CHAT_FALLBACK_POLL_MS } from "./useUnifiedChat/useChatMessages";
import { useChatPresence } from "./useUnifiedChat/useChatPresence";
import { useChatSending } from "./useUnifiedChat/useChatSending";
import type { UseUnifiedChatOptions } from "./useUnifiedChat/types";

export { CHAT_FALLBACK_POLL_MS } from "./useUnifiedChat/useChatMessages";
export { fetchShowOnlineStatus } from "./useUnifiedChat/presenceGate";
export { useOnlineStatus } from "./useUnifiedChat/useOnlineStatus";
export { useUnreadCount } from "./useUnifiedChat/useUnreadCount";
export type { ChatConnectionStatus, PresenceUser, TypingUser, UseUnifiedChatOptions } from "./useUnifiedChat/types";

/**
 * Hook for real-time chat subscriptions
 * Handles food sharing rooms with typing indicators and presence
 */
export function useUnifiedChat({
  userId,
  userName = "",
  userAvatar = "",
  roomId,
  onNewFoodMessage,
  onTypingChange,
  onPresenceChange,
  onMessageRead,
  fallbackPollMs = CHAT_FALLBACK_POLL_MS,
  reconnectBaseMs,
  reconnectJitter = true,
}: UseUnifiedChatOptions) {
  const { isRealtimeDegraded } = useChatMessages({
    userId,
    roomId,
    onNewFoodMessage,
    fallbackPollMs,
    reconnectBaseMs,
    reconnectJitter,
  });

  const { typingUsers, onlineUsers, connectionStatus, presenceChannelRef, presenceVisibleRef } = useChatPresence({
    userId,
    userName,
    userAvatar,
    roomId,
    onTypingChange,
    onPresenceChange,
    onMessageRead,
    reconnectBaseMs,
    reconnectJitter,
  });

  const { isTyping, sendTypingIndicator, sendReadReceipt, subscribeToAllRooms } = useChatSending({
    userId,
    userName,
    userAvatar,
    presenceChannelRef,
    presenceVisibleRef,
  });

  return {
    subscribeToAllRooms,
    typingUsers,
    onlineUsers,
    isTyping,
    connectionStatus,
    isRealtimeDegraded,
    sendTypingIndicator,
    sendReadReceipt,
  };
}
