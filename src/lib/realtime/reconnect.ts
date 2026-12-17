/**
 * Exponential backoff for realtime channel reconnection.
 *
 * Mirrors the Android RealtimeChannelManager retry curve (see
 * docs/03-features/chat/README.md, "Delivery contract"): 1s doubling to a
 * 30s ceiling, plus jitter so a fleet of clients that lost the same socket
 * does not stampede the server on the same tick.
 */

export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_MAX_MS = 30_000;

/**
 * Delay before reconnect attempt number `attempt` (0-based).
 * `jitter` spreads the delay over [half, full] of the exponential slot to
 * avoid synchronised reconnect storms; pass false for deterministic tests.
 */
export function computeBackoffDelay(
  attempt: number,
  baseMs: number = RECONNECT_BASE_MS,
  maxMs: number = RECONNECT_MAX_MS,
  jitter: boolean = true,
): number {
  const slot = Math.min(baseMs * 2 ** Math.max(0, attempt), maxMs);
  if (!jitter) return slot;
  return slot / 2 + Math.random() * (slot / 2);
}
