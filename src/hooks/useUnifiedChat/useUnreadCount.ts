"use client";

import { createClient } from "@/lib/supabase/client";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { useCallback, useEffect, useRef, useState } from "react";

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
