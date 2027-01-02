"use client";

import { createClient } from "@/lib/supabase/client";
import { useChatStore } from "@/store/zustand/useChatStore";
import type { TimerHandle } from "@/types/timer.types";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChannelRef, PresenceVisibleRef } from "./types";

type UseChatSendingOptions = {
  userId: string | null;
  userName: string;
  userAvatar: string;
  presenceChannelRef: ChannelRef;
  presenceVisibleRef: PresenceVisibleRef;
};

/**
 * Outbound chat signals on the presence channel owned by `useChatPresence`:
 * typing indicators (privacy-gated), read receipts, and the all-rooms
 * unread-indicator subscription.
 */
export function useChatSending({
  userId,
  userName,
  userAvatar,
  presenceChannelRef,
  presenceVisibleRef,
}: UseChatSendingOptions) {
  const typingTimeoutRef = useRef<TimerHandle | null>(null);
  const [isTyping, setIsTyping] = useState(false);

  const { updateRoomInList } = useChatStore();

  // Send typing indicator - using ref to avoid self-reference issue
  const sendTypingIndicatorRef = useRef<(typing: boolean) => void>(undefined);

  const sendTypingIndicator = useCallback(
    (typing: boolean) => {
      if (!presenceChannelRef.current || !userId) return;
      // Privacy gate: an opted-out user's typing is not broadcast — typing
      // is an activity signal covered by the same `show_online_status`
      // preference (see fetchShowOnlineStatus).
      if (!presenceVisibleRef.current) return;

      // Clear existing timeout
      if (typingTimeoutRef.current) {
        clearTimeout(typingTimeoutRef.current);
      }

      // Broadcast typing status
      presenceChannelRef.current.send({
        type: "broadcast",
        event: "typing",
        payload: {
          userId,
          userName,
          avatarUrl: userAvatar,
          isTyping: typing,
        },
      });

      setIsTyping(typing);

      // Auto-stop typing after 3 seconds
      if (typing) {
        typingTimeoutRef.current = setTimeout(() => {
          sendTypingIndicatorRef.current?.(false);
        }, 3000);
      }
    },
    [userId, userName, userAvatar, presenceChannelRef, presenceVisibleRef],
  );

  // Keep ref updated in effect to avoid render-time mutation
  useEffect(() => {
    sendTypingIndicatorRef.current = sendTypingIndicator;
  }, [sendTypingIndicator]);

  // Send read receipt
  const sendReadReceipt = useCallback(
    (messageId: string) => {
      if (!presenceChannelRef.current || !userId) return;

      presenceChannelRef.current.send({
        type: "broadcast",
        event: "read",
        payload: {
          userId,
          messageId,
          readAt: new Date().toISOString(),
        },
      });
    },
    [userId, presenceChannelRef],
  );

  // Subscribe to all rooms for unread indicators
  const subscribeToAllRooms = useCallback(() => {
    if (!userId) return null;

    const supabase = createClient();

    const channel = supabase
      .channel("all-rooms")
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "rooms",
        },
        (payload) => {
          const updatedRoom = payload.new as {
            id: string;
            last_message: string;
            last_message_time: string;
            last_message_sent_by: string;
            last_message_seen_by: string;
          };

          // Update room in store
          updateRoomInList(updatedRoom.id, {
            last_message: updatedRoom.last_message,
            last_message_time: updatedRoom.last_message_time,
            last_message_sent_by: updatedRoom.last_message_sent_by,
            last_message_seen_by: updatedRoom.last_message_seen_by,
          });
        },
      )
      .subscribe();

    return channel;
  }, [userId, updateRoomInList]);

  return {
    isTyping,
    sendTypingIndicator,
    sendReadReceipt,
    subscribeToAllRooms,
  };
}
