/**
 * Rate limiting and in-memory event deduplication for the webhook entry
 * point. Caches and helpers extracted verbatim from webhook.ts (t_a614e5d2
 * split); health/metrics endpoints read the cache sizes through here.
 */

import { logger } from "../../_shared/logger.ts";
import type { SubscriptionPlatform } from "../../_shared/subscriptions/types.ts";
import {
  DEDUP_MAX_SIZE,
  DEDUP_TTL_MS,
  PLATFORM_RATE_LIMITS,
  RATE_LIMIT_MAX_REQUESTS,
  RATE_LIMIT_WINDOW_MS,
} from "./config.ts";

export const dedupCache = new Map<string, number>();
export const rateLimitCache = new Map<
  string,
  { count: number; windowStart: number }
>();

function evictDedupCache(): void {
  if (dedupCache.size <= DEDUP_MAX_SIZE) return;

  const entries = [...dedupCache.entries()].sort((a, b) => a[1] - b[1]);
  const deleteCount = Math.floor(entries.length * 0.2);

  for (let i = 0; i < deleteCount; i++) {
    dedupCache.delete(entries[i][0]);
  }

  logger.info("Evicted dedup cache entries", {
    deletedCount: deleteCount,
    newSize: dedupCache.size,
  });
}

export function checkRateLimit(
  clientIp: string,
  platform?: SubscriptionPlatform,
): boolean {
  const now = Date.now();
  const key = platform ? `${platform}:${clientIp}` : clientIp;

  const limits = platform
    ? PLATFORM_RATE_LIMITS[platform]
    : { maxRequests: RATE_LIMIT_MAX_REQUESTS, windowMs: RATE_LIMIT_WINDOW_MS };

  const existing = rateLimitCache.get(key);

  if (!existing || now - existing.windowStart > limits.windowMs) {
    rateLimitCache.set(key, { count: 1, windowStart: now });
    return true;
  }

  if (existing.count >= limits.maxRequests) {
    return false;
  }

  existing.count++;
  return true;
}

export function checkDedup(eventId: string): boolean {
  const now = Date.now();

  if (dedupCache.size > 0 && dedupCache.size % 100 === 0) {
    for (const [key, timestamp] of dedupCache.entries()) {
      if (now - timestamp > DEDUP_TTL_MS) {
        dedupCache.delete(key);
      }
    }
  }

  if (dedupCache.has(eventId)) {
    return false;
  }

  evictDedupCache();

  dedupCache.set(eventId, now);
  return true;
}
