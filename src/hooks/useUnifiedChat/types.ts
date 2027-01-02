import type { RoomParticipantsType } from "@/api/chatAPI";
import type { RealtimeChannel } from "@supabase/supabase-js";

export type TypingUser = {
  id: string;
  name: string;
  avatarUrl?: string;
};

export type PresenceUser = {
  id: string;
  name: string;
  avatarUrl?: string;
  online_at: string;
};

export type ChatConnectionStatus = "connected" | "disconnected" | "reconnecting";

/** Mutable ref to a realtime channel, shared between channel owners and senders. */
export type ChannelRef = {
  current: RealtimeChannel | null;
};

/** Mutable ref to the presence-visibility gate (fail-closed until confirmed). */
export type PresenceVisibleRef = {
  current: boolean;
};

export type UseUnifiedChatOptions = {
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
