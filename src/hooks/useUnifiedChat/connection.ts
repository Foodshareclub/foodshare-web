import { computeBackoffDelay } from "@/lib/realtime/reconnect";

/**
 * Reconnect lifecycle for one realtime channel.
 *
 * Shared by the message channel and the presence channel, which rebuild
 * identically: on CHANNEL_ERROR/TIMED_OUT/CLOSED the channel is torn down
 * and re-created with exponential backoff (computeBackoffDelay), and a
 * browser `online` event resets the attempt counter and retries
 * immediately — the backoff slot need not run out when the network itself
 * came back. The channel's own subscribe handler reports health through
 * `markHealthy`/`markUnhealthy` and calls `scheduleReconnect` on failure.
 *
 * `connect` and `teardownChannel` are supplied by the owning hook; they are
 * only invoked after construction (from subscribe callbacks, timers, or the
 * `online` listener), so the factory may capture them directly.
 */
export type ChannelReconnect = {
  scheduleReconnect: () => void;
  handleOnline: () => void;
  dispose: () => void;
  isDisposed: () => boolean;
  isHealthy: () => boolean;
  markHealthy: () => void;
  markUnhealthy: () => void;
};

export function createChannelReconnect(options: {
  reconnectBaseMs: number | undefined;
  reconnectJitter: boolean;
  teardownChannel: () => void;
  connect: () => void;
}): ChannelReconnect {
  const { reconnectBaseMs, reconnectJitter, teardownChannel, connect } = options;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectAttempt = 0;
  let channelHealthy = false;
  let disposed = false;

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

  return {
    scheduleReconnect,
    handleOnline,
    dispose: () => {
      disposed = true;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    },
    isDisposed: () => disposed,
    isHealthy: () => channelHealthy,
    markHealthy: () => {
      channelHealthy = true;
      reconnectAttempt = 0;
    },
    markUnhealthy: () => {
      channelHealthy = false;
    },
  };
}
