"use client";

import type { RoomParticipantsType } from "@/api/chatAPI";
import { createClient } from "@/lib/supabase/client";
import { useChatStore } from "@/store/zustand/useChatStore";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import { createChannelReconnect } from "./connection";

/** How often the degraded-mode fallback re-fetches the room while Realtime is down. */
export const CHAT_FALLBACK_POLL_MS = 15_000;

type UseChatMessagesOptions = {
  userId: string | null;
  roomId?: string;
  onNewFoodMessage?: (message: RoomParticipantsType) => void;
  fallbackPollMs: number;
  reconnectBaseMs?: number;
  reconnectJitter: boolean;
};

/**
 * Message channel: `postgres_changes` INSERT delivery with dedupe, plus a
 * degraded-mode polling fallback while Realtime is down. Rebuilds the
 * channel with exponential backoff via `createChannelReconnect`.
 */
export function useChatMessages({
  userId,
  roomId,
  onNewFoodMessage,
  fallbackPollMs,
  reconnectBaseMs,
  reconnectJitter,
}: UseChatMessagesOptions) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  // Message-channel health, tracked separately from the presence channel:
  // when the postgres_changes channel degrades, the fallback poller below
  // keeps messages flowing (see docs/03-features/chat/README.md).
  const [isRealtimeDegraded, setIsRealtimeDegraded] = useState(false);

  const { addMessage, setNewMessage } = useChatStore();

  // Subscribe to food sharing room messages
  useEffect(() => {
    if (!userId || !roomId) return;

    const supabase = createClient();

    // Clean up existing channel
    if (channelRef.current) {
      supabase.removeChannel(channelRef.current);
    }

    // Delivered-message ids + the degraded-mode window. The poller only
    // delivers rows newer than `degradedSince` that it has not delivered
    // before: rows from before the outage are already on screen (initial
    // fetch or pre-degradation realtime), so re-delivering them would
    // duplicate. The container appends blindly, so dedupe lives here.
    const deliveredIds = new Set<string>();
    let degradedSince: string | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const deliver = (message: RoomParticipantsType) => {
      if (!message.id || deliveredIds.has(message.id)) return;
      deliveredIds.add(message.id);
      addMessage(message);
      setNewMessage(message);
      onNewFoodMessage?.(message);
    };

    const pollOnce = async () => {
      if (!degradedSince) return;
      const { data, error } = await supabase
        .from("room_participants")
        .select("*")
        .eq("room_id", roomId)
        .gt("timestamp", degradedSince)
        .order("timestamp", { ascending: true })
        .limit(50);
      if (error || !data) return;
      for (const row of data as RoomParticipantsType[]) {
        // Mirror the realtime path: never re-deliver our own messages.
        if (row.profile_id === userId) continue;
        deliver(row);
      }
    };

    const startPolling = () => {
      // Small overlap window: clock skew between client and DB must not make
      // the fallback miss messages that were in flight when Realtime dropped.
      // deliveredIds keeps any overlap from duplicating.
      degradedSince = degradedSince ?? new Date(Date.now() - 10_000).toISOString();
      setIsRealtimeDegraded(true);
      void pollOnce();
      if (!pollTimer) {
        pollTimer = setInterval(() => void pollOnce(), fallbackPollMs);
      }
    };

    const stopPolling = () => {
      setIsRealtimeDegraded(false);
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const teardownChannel = () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };

    const connect = () => {
      if (lifecycle.isDisposed()) return;
      const channel = supabase
        .channel(`room:${roomId}`)
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "room_participants",
            filter: `room_id=eq.${roomId}`,
          },
          (payload) => {
            const newMessage = payload.new as RoomParticipantsType;

            // Only process messages from other users
            if (newMessage.profile_id !== userId) {
              deliver(newMessage);
            }
          },
        )
        .subscribe((status) => {
          if (lifecycle.isDisposed()) return;
          if (status === "SUBSCRIBED") {
            lifecycle.markHealthy();
            stopPolling();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            lifecycle.markUnhealthy();
            startPolling();
            lifecycle.scheduleReconnect();
          }
        });

      channelRef.current = channel;
    };

    const lifecycle = createChannelReconnect({
      reconnectBaseMs,
      reconnectJitter,
      teardownChannel,
      connect,
    });

    connect();
    window.addEventListener("online", lifecycle.handleOnline);

    return () => {
      lifecycle.dispose();
      window.removeEventListener("online", lifecycle.handleOnline);
      if (pollTimer) clearInterval(pollTimer);
      teardownChannel();
    };
  }, [userId, roomId, addMessage, setNewMessage, onNewFoodMessage, fallbackPollMs, reconnectBaseMs, reconnectJitter]);

  return { isRealtimeDegraded };
}
