"use client";

import { createClient } from "@/lib/supabase/client";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useEffect, useRef, useState } from "react";
import { fetchShowOnlineStatus } from "./presenceGate";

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
