"use client";

import { createClient } from "@/lib/supabase/client";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import { createChannelReconnect } from "./connection";
import { fetchShowOnlineStatus } from "./presenceGate";
import type { ChannelRef, ChatConnectionStatus, PresenceUser, PresenceVisibleRef, TypingUser } from "./types";

type UseChatPresenceOptions = {
  userId: string | null;
  userName: string;
  userAvatar: string;
  roomId?: string;
  onTypingChange?: (users: TypingUser[]) => void;
  onPresenceChange?: (users: PresenceUser[]) => void;
  onMessageRead?: (messageId: string, readBy: string) => void;
  reconnectBaseMs?: number;
  reconnectJitter: boolean;
};

/**
 * Presence + typing-receive channel: presence sync, typing broadcasts, and
 * read receipts, gated by the `show_online_status` privacy preference.
 * Owns the presence channel ref and the visibility gate; outbound typing /
 * read sends go through `useChatSending` against the same refs.
 */
export function useChatPresence({
  userId,
  userName,
  userAvatar,
  roomId,
  onTypingChange,
  onPresenceChange,
  onMessageRead,
  reconnectBaseMs,
  reconnectJitter,
}: UseChatPresenceOptions) {
  const presenceChannelRef = useRef<RealtimeChannel | null>(null);
  // Privacy gate mirror: false until `show_online_status` is confirmed visible
  // (fail closed). Gates presence track + typing broadcast; see fetchShowOnlineStatus.
  const presenceVisibleRef = useRef(false);
  const typingUsersRef = useRef<TypingUser[]>([]); // Ref to avoid dependency issues

  const [typingUsers, setTypingUsers] = useState<TypingUser[]>([]);
  const [onlineUsers, setOnlineUsers] = useState<PresenceUser[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<ChatConnectionStatus>("disconnected");

  // Keep typingUsersRef in sync with state (avoids dependency issues)
  useEffect(() => {
    typingUsersRef.current = typingUsers;
  }, [typingUsers]);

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
    let cancelled = false;

    const teardownChannel = () => {
      if (presenceChannelRef.current) {
        supabase.removeChannel(presenceChannelRef.current);
        presenceChannelRef.current = null;
      }
    };

    const connect = () => {
      if (lifecycle.isDisposed()) return;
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
        if (lifecycle.isDisposed()) return;
        if (status === "SUBSCRIBED") {
          lifecycle.markHealthy();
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
          lifecycle.markUnhealthy();
          setConnectionStatus("reconnecting");
          lifecycle.scheduleReconnect();
        }
      });

      presenceChannelRef.current = channel;
    };

    const lifecycle = createChannelReconnect({
      reconnectBaseMs,
      reconnectJitter,
      teardownChannel,
      connect,
    });

    // Presence privacy gate (t_447d6951): resolve `show_online_status`
    // asynchronously. The channel connects synchronously (setup does not
    // depend on the preference); only the track/broadcast emits are gated
    // via presenceVisibleRef, which starts false (fail closed). A hidden
    // user still subscribes — they see others' presence and typing — but
    // never appears in the presence state themselves.
    connect();
    void (async () => {
      const visible = await fetchShowOnlineStatus(supabase, userId);
      if (lifecycle.isDisposed() || cancelled) return;
      presenceVisibleRef.current = visible;
      const existing = presenceChannelRef.current;
      if (visible && existing && lifecycle.isHealthy()) {
        // Race path: SUBSCRIBED fired before the preference resolved.
        await existing.track({
          id: userId,
          name: userName,
          avatarUrl: userAvatar,
          online_at: new Date().toISOString(),
        });
      }
    })();
    window.addEventListener("online", lifecycle.handleOnline);

    return () => {
      lifecycle.dispose();
      cancelled = true;
      window.removeEventListener("online", lifecycle.handleOnline);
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

  return {
    typingUsers,
    onlineUsers,
    connectionStatus,
    presenceChannelRef: presenceChannelRef as ChannelRef,
    presenceVisibleRef: presenceVisibleRef as PresenceVisibleRef,
  };
}
