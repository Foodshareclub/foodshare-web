"use client";

/**
 * Drains the persistent chat outbox (t_9fa2d559).
 *
 * Single-flight: one flush loop per hook instance, guarded by a ref, so an
 * `online` event firing mid-flush (or a manual retry tap) can never start a
 * second concurrent pass over the same entries — the client-side half of
 * "no duplicate sends". Entries are removed only after the deliver function
 * confirms success; a failure bumps the attempt counter, backs off, and
 * yields — the next `online` event or timer resumes the drain.
 */

import {
  bumpOutboxAttempts,
  enqueueOutbox,
  listOutbox,
  removeOutbox,
  type QueuedChatMessage,
} from "@/lib/chat/offlineOutbox";
import { computeBackoffDelay } from "@/lib/realtime/reconnect";
import { useCallback, useEffect, useRef, useState } from "react";

/** Result of one delivery attempt for a queued message. */
export type DeliverOutcome = "sent" | "retry" | "drop";

type UseChatOutboxOptions = {
  roomId: string;
  /** Attempts one delivery. Must be stable across renders (useCallback). */
  deliver: (message: QueuedChatMessage) => Promise<DeliverOutcome>;
  /** Base delay between failed attempts; tests inject a short value. */
  backoffBaseMs?: number;
  /** Jitter the backoff; tests pass false for determinism. */
  jitter?: boolean;
};

export type UseChatOutboxResult = {
  /** Queued messages for this room, oldest first (UI mirror of storage). */
  pending: QueuedChatMessage[];
  /** True while a flush loop is running. */
  isFlushing: boolean;
  /** Queue a message and try to deliver it immediately when online. */
  enqueue: (message: Omit<QueuedChatMessage, "attempts">) => void;
  /** Force a drain now (manual retry); no-op while already flushing. */
  flushNow: () => void;
};

export function useChatOutbox({
  roomId,
  deliver,
  backoffBaseMs = 1_000,
  jitter = true,
}: UseChatOutboxOptions): UseChatOutboxResult {
  const [pending, setPending] = useState<QueuedChatMessage[]>([]);
  const [isFlushing, setIsFlushing] = useState(false);
  const flushingRef = useRef(false);
  const disposedRef = useRef(false);
  const deliverRef = useRef(deliver);
  const roomIdRef = useRef(roomId);

  // Keep refs current without re-triggering the flush loop.
  useEffect(() => {
    deliverRef.current = deliver;
    roomIdRef.current = roomId;
  }, [deliver, roomId]);

  const refresh = useCallback(() => {
    if (!disposedRef.current) {
      setPending(listOutbox(roomIdRef.current));
    }
  }, []);

  const flush = useCallback(async () => {
    if (flushingRef.current || disposedRef.current) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    flushingRef.current = true;
    setIsFlushing(true);
    try {
      let attempt = 0;
      while (!disposedRef.current) {
        if (typeof navigator !== "undefined" && !navigator.onLine) break;
        const items = listOutbox(roomIdRef.current);
        if (items.length === 0) break;
        const entry = items[0];
        let outcome: DeliverOutcome;
        try {
          outcome = await deliverRef.current(entry);
        } catch {
          // Transport threw mid-request: the insert may or may not have
          // committed. Same clientId goes out again; a server-side idempotency
          // key (follow-up card) collapses this into exactly-once.
          outcome = "retry";
        }
        if (disposedRef.current) break;
        if (outcome === "sent" || outcome === "drop") {
          removeOutbox(entry.clientId);
          attempt = 0;
          continue;
        }
        // "retry": back off, then yield the loop. The next online event,
        // timer, or manual flush resumes from the same entry.
        bumpOutboxAttempts(entry.clientId);
        attempt += 1;
        await new Promise((resolve) =>
          setTimeout(resolve, computeBackoffDelay(attempt - 1, backoffBaseMs, 30_000, jitter)),
        );
        break;
      }
    } finally {
      flushingRef.current = false;
      if (!disposedRef.current) {
        setIsFlushing(false);
        refresh();
      }
    }
  }, [backoffBaseMs, jitter, refresh]);

  // Resume on connectivity return + drain anything persisted from a previous
  // session on mount.
  useEffect(() => {
    disposedRef.current = false;
    refresh();
    const handleOnline = () => void flush();
    window.addEventListener("online", handleOnline);
    if (typeof navigator !== "undefined" && navigator.onLine) {
      void flush();
    }
    return () => {
      disposedRef.current = true;
      window.removeEventListener("online", handleOnline);
    };
  }, [flush, refresh]);

  const enqueue = useCallback(
    (message: Omit<QueuedChatMessage, "attempts">) => {
      enqueueOutbox({ ...message, attempts: 0 });
      refresh();
      if (typeof navigator !== "undefined" && navigator.onLine) {
        void flush();
      }
    },
    [flush, refresh],
  );

  const flushNow = useCallback(() => void flush(), [flush]);

  return { pending, isFlushing, enqueue, flushNow };
}
