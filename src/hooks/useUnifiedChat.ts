"use client";

/**
 * Unified Chat Hook
 * Real-time subscriptions for food sharing chat system
 * Includes typing indicators, presence, and read receipts
 */

import type { RoomParticipantsType } from "@/api/chatAPI";
import { computeBackoffDelay } from "@/lib/realtime/reconnect";
import { createClient } from "@/lib/supabase/client";
import { useChatStore } from "@/store/zustand/useChatStore";
import type { TimerHandle } from "@/types/timer.types";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";

type TypingUser = {
  id: string;
  name: string;
  avatarUrl?: string;
};

type PresenceUser = {
  id: string;
  name: string;
  avatarUrl?: string;
  online_at: string;
};

type UseUnifiedChatOptions = {
  userId: string | null;
  userName?: string;
  userAvatar?: string;
  roomId?: string; // Food sharing room ID
  onNewFoodMessage?: (message: RoomParticipantsType) => void;
  onTypingChange?: (users: TypingUser[]) => void;
  onPresenceChange?: (users: PresenceUser[]) => void;
  onMessageRead?: (messageId: string, readBy: string) => void;
  /** Degraded-mode polling interval; tests inject a short value. */
  fallbackPollMs?: number;
  /** Base delay for realtime reconnect backoff; tests inject a short value. */
  reconnectBaseMs?: number;
  /** Jitter the reconnect backoff; tests pass false for determinism. */
  reconnectJitter?: boolean;
};

/** How often the degraded-mode fallback re-fetches the room while Realtime is down. */
export const CHAT_FALLBACK_POLL_MS = 15_000;

/**
 * Presence visibility gate (privacy).
 *
 * Reads the current user's `show_online_status` notification preference
 * ("Let others see when you are online", stored in
 * `profiles.notification_preferences`, DB default true). Presence is
 * Realtime-ephemeral: a user who does not `track()` on the presence channel
 * is invisible to everyone else on it, so gating the track/broadcast call
 * sites is the enforcement point for the opt-out.
 *
 * Semantics:
 * - preference missing/null -> visible (matches the DB COALESCE(..., true) default);
 * - preference explicitly false -> hidden;
 * - fetch error -> hidden (fail closed: an unreadable preference must never
 *   leak presence for a user who may have opted out).
 */
export async function fetchShowOnlineStatus(
  supabase: { from: (table: string) => unknown },
  userId: string,
): Promise<boolean> {
  try {
    const query = supabase.from("profiles") as {
      select: (cols: string) => {
        eq: (
          col: string,
          val: string,
        ) => {
          single: () => Promise<{ data: { notification_preferences?: unknown } | null; error: unknown }>;
        };
      };
    };
    const { data, error } = await query.select("notification_preferences").eq("id", userId).single();
    if (error || !data) return false;
    const prefs = data.notification_preferences as Record<string, unknown> | null | undefined;
    return prefs?.show_online_status !== false;
  } catch {
    return false;
  }
}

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
  const channelRef = useRef<RealtimeChannel | null>(null);
  const presenceChannelRef = useRef<RealtimeChannel | null>(null);
  // Privacy gate mirror: false until `show_online_status` is confirmed visible
  // (fail closed). Gates presence track + typing broadcast; see fetchShowOnlineStatus.
  const presenceVisibleRef = useRef(false);
  const typingTimeoutRef = useRef<TimerHandle | null>(null);
  const typingUsersRef = useRef<TypingUser[]>([]); // Ref to avoid dependency issues

  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<PresenceUser[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState<"connected" | "disconnected" | "reconnecting">(
    "disconnected",
  );
  // Message-channel health, tracked separately from the presence channel:
  // when the postgres_changes channel degrades, the fallback poller below
  // keeps messages flowing (see docs/03-features/chat/README.md).
  const [isRealtimeDegraded, setIsRealtimeDegraded] = useState(false);

  const { addMessage, setNewMessage, updateRoomInList } = useChatStore();

  // Keep typingUsersRef in sync with state (avoids dependency issues)
  useEffect(() => {
    typingUsersRef.current = typingUsers;
  }, [typingUsers]);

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

    // Reconnect lifecycle: when the channel degrades, the poller above keeps
    // messages flowing while we rebuild the channel with exponential backoff
    // (computeBackoffDelay). A browser `online` event resets the attempt
    // counter and retries immediately — the backoff slot need not run out
    // when the network itself came back.
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;
    let channelHealthy = false;
    let disposed = false;

    const teardownChannel = () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      if (reconnectTimer || disposed) return;
      const delay = computeBackoffDelay(reconnectAttempt, reconnectBaseMs, undefined, reconnectJitter);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (disposed) return;
        teardownChannel();
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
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
          if (disposed) return;
          if (status === "SUBSCRIBED") {
            channelHealthy = true;
            reconnectAttempt = 0;
            stopPolling();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            channelHealthy = false;
            startPolling();
            scheduleReconnect();
          }
        });

      channelRef.current = channel;
    };

    const handleOnline = () => {
      if (disposed || (channelHealthy && !reconnectTimer)) return;
      reconnectAttempt = 0;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      teardownChannel();
      connect();
    };

    connect();
    window.addEventListener("online", handleOnline);

    return () => {
      disposed = true;
      window.removeEventListener("online", handleOnline);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (pollTimer) clearInterval(pollTimer);
      teardownChannel();
    };
  }, [userId, roomId, addMessage, setNewMessage, onNewFoodMessage, fallbackPollMs, reconnectBaseMs, reconnectJitter]);

  // Subscribe to presence and typing indicators
  useEffect(() => {
    if (!userId || !roomId) return;

    const supabase = createClient();

    // Clean up existing channel
    if (presenceChannelRef.current) {
      supabase.removeChannel(presenceChannelRef.current);
    }

    // Subscribe and track presence with reconnection logic. The old
    // remove-channel-and-hope path never re-subscribed (the effect deps never
    // change), so presence died permanently after one error; rebuild the
    // channel explicitly with the same backoff lifecycle as the message
    // channel. `online` events retry immediately.
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectAttempt = 0;
    let channelHealthy = false;
    let disposed = false;
    let cancelled = false;

    const teardownChannel = () => {
      if (presenceChannelRef.current) {
        supabase.removeChannel(presenceChannelRef.current);
        presenceChannelRef.current = null;
      }
    };

    const scheduleReconnect = () => {
      if (reconnectTimer || disposed) return;
      const delay = computeBackoffDelay(reconnectAttempt, reconnectBaseMs, undefined, reconnectJitter);
      reconnectAttempt += 1;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (disposed) return;
        teardownChannel();
        connect();
      }, delay);
    };

    const connect = () => {
      if (disposed) return;
      const channel = supabase.channel(`presence:${roomId}`, {
        config: {
          presence: {
            key: userId,
          },
        },
      });

      // Handle presence sync
      channel.on("presence", { event: "sync" }, () => {
        const state = channel.presenceState<{
          id: string;
          name: string;
          avatarUrl?: string;
          online_at: string;
        }>();
        const users: PresenceUser[] = [];

        Object.values(state).forEach((presences) => {
          presences.forEach((presence) => {
            if (presence.id !== userId) {
              users.push(presence);
            }
          });
        });

        setOnlineUsers(users);
        onPresenceChange?.(users);
      });

      // Handle typing broadcasts
      channel.on("broadcast", { event: "typing" }, ({ payload }) => {
        if (payload.userId !== userId) {
          setTypingUsers((prev) => {
            const exists = prev.some((u) => u.id === payload.userId);
            if (payload.isTyping && !exists) {
              const updated = [
                ...prev,
                {
                  id: payload.userId,
                  name: payload.userName,
                  avatarUrl: payload.avatarUrl,
                },
              ];
              onTypingChange?.(updated); // Use fresh value, not stale closure
              return updated;
            }
            if (!payload.isTyping) {
              const updated = prev.filter((u) => u.id !== payload.userId);
              onTypingChange?.(updated);
              return updated;
            }
            return prev;
          });
        }
      });

      // Handle read receipts
      channel.on("broadcast", { event: "read" }, ({ payload }) => {
        if (payload.userId !== userId) {
          onMessageRead?.(payload.messageId, payload.userId);
        }
      });

      channel.subscribe(async (status) => {
        if (disposed) return;
        if (status === "SUBSCRIBED") {
          channelHealthy = true;
          reconnectAttempt = 0;
          setConnectionStatus("connected");
          // Privacy gate: only track presence when the user's
          // `show_online_status` preference confirms visibility. A hidden
          // user still subscribes (they see others' presence and typing)
          // but never appears in the presence state themselves.
          if (presenceVisibleRef.current) {
            await channel.track({
              id: userId,
              name: userName,
              avatarUrl: userAvatar,
              online_at: new Date().toISOString(),
            });
          }
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          channelHealthy = false;
          setConnectionStatus("reconnecting");
          scheduleReconnect();
        }
      });

      presenceChannelRef.current = channel;
    };

    const handleOnline = () => {
      if (disposed || (channelHealthy && !reconnectTimer)) return;
      reconnectAttempt = 0;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      teardownChannel();
      connect();
    };

    // Presence privacy gate (t_447d6951): resolve `show_online_status`
    // asynchronously. The channel connects synchronously (setup does not
    // depend on the preference); only the track/broadcast emits are gated
    // via presenceVisibleRef, which starts false (fail closed). A hidden
    // user still subscribes — they see others' presence and typing — but
    // never appears in the presence state themselves.
    connect();
    void (async () => {
      const visible = await fetchShowOnlineStatus(supabase, userId);
      if (disposed || cancelled) return;
      presenceVisibleRef.current = visible;
      const existing = presenceChannelRef.current;
      if (visible && existing && channelHealthy) {
        // Race path: SUBSCRIBED fired before the preference resolved.
        await existing.track({
          id: userId,
          name: userName,
          avatarUrl: userAvatar,
          online_at: new Date().toISOString(),
        });
      }
    })();
    window.addEventListener("online", handleOnline);

    return () => {
      disposed = true;
      cancelled = true;
      window.removeEventListener("online", handleOnline);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      teardownChannel();
    };
    // Removed typingUsers from deps to prevent infinite re-subscriptions
  }, [
    userId,
    userName,
    userAvatar,
    roomId,
    onPresenceChange,
    onTypingChange,
    onMessageRead,
    reconnectBaseMs,
    reconnectJitter,
  ]);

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
    [userId, userName, userAvatar],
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
    [userId],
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

/**
 * Hook for global unread message count
 * Fetches initial count and subscribes to room changes for real-time updates
 */
export function useUnreadCount(userId: string | null) {
  const channelRef = useRef<RealtimeChannel | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);

  // Fetch unread count from database
  const fetchUnreadCount = useCallback(async () => {
    if (!userId) {
      setUnreadCount(0);
      setIsLoading(false);
      return;
    }

    const supabase = createClient();

    // Count rooms where user is participant and hasn't seen the last message
    const { count, error } = await supabase
      .from("rooms")
      .select("*", { count: "exact", head: true })
      .or(`sharer.eq.${userId},requester.eq.${userId}`)
      .neq("last_message_seen_by", userId)
      .not("last_message", "is", null)
      .neq("last_message", "");

    if (!error) {
      setUnreadCount(count || 0);
    }
    setIsLoading(false);
  }, [userId]);

  // Fetch initial count on mount - using IIFE to handle async and state
  useEffect(() => {
    let isMounted = true;

    (async () => {
      if (!userId) {
        if (isMounted) {
          setUnreadCount(0);
          setIsLoading(false);
        }
        return;
      }

      const supabase = createClient();
      const { count, error } = await supabase
        .from("rooms")
        .select("*", { count: "exact", head: true })
        .or(`sharer.eq.${userId},requester.eq.${userId}`)
        .neq("last_message_seen_by", userId)
        .not("last_message", "is", null)
        .neq("last_message", "");

      if (isMounted) {
        if (!error) {
          setUnreadCount(count || 0);
        }
        setIsLoading(false);
      }
    })();

    return () => {
      isMounted = false;
    };
  }, [userId]);

  // Subscribe to room changes for real-time updates
  useEffect(() => {
    if (!userId) return;

    const supabase = createClient();

    const channel = supabase
      .channel(`unread-count-${userId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "rooms",
        },
        () => {
          // Re-fetch count when any room changes
          fetchUnreadCount();
        },
      )
      .subscribe();

    channelRef.current = channel;

    return () => {
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, [userId, fetchUnreadCount]);

  return { unreadCount, isLoading, refetch: fetchUnreadCount };
}

/**
 * Hook for user online status
 */
export function useOnlineStatus(userId: string | null) {
  const [isOnline, setIsOnline] = useState(true);
  const channelRef = useRef<RealtimeChannel | null>(null);

  useEffect(() => {
    if (!userId) return;

    const supabase = createClient();
    // Privacy gate: resolve `show_online_status` before any track. Fail
    // closed — an unreadable preference means this user does not appear on
    // the global presence channel (see fetchShowOnlineStatus).
    let disposed = false;
    void fetchShowOnlineStatus(supabase, userId).then((visible) => {
      if (disposed || !visible) return;
      startTracking();
    });

    const channel = supabase.channel("online-status", {
      config: {
        presence: {
          key: userId,
        },
      },
    });

    let subscribedVisible = false;
    channel.subscribe(async (status) => {
      if (status === "SUBSCRIBED" && subscribedVisible) {
        await channel.track({
          user_id: userId,
          online_at: new Date().toISOString(),
        });
      }
    });

    channelRef.current = channel;

    function startTracking() {
      subscribedVisible = true;
      if (channelRef.current) {
        channelRef.current.track({
          user_id: userId,
          online_at: new Date().toISOString(),
        });
      }
    }

    // Handle visibility change
    const handleVisibilityChange = () => {
      setIsOnline(!document.hidden);
      if (!document.hidden && channelRef.current && subscribedVisible) {
        channelRef.current.track({
          user_id: userId,
          online_at: new Date().toISOString(),
        });
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      disposed = true;
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (channelRef.current) {
        supabase.removeChannel(channelRef.current);
        channelRef.current = null;
      }
    };
  }, [userId]);

  return isOnline;
}
