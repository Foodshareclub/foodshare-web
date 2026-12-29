/**
 * Tuning constants for the subscription webhook pipeline.
 * Extracted verbatim from webhook.ts (t_a614e5d2 split — values unchanged).
 */

import type {
  SubscriptionEventType,
  SubscriptionPlatform,
} from "../../_shared/subscriptions/types.ts";

// =============================================================================
// Configuration
// =============================================================================

export const RETRY_CONFIG = {
  maxRetries: 3,
  baseDelayMs: 100,
  maxDelayMs: 2000,
  backoffMultiplier: 2,
};

export const PLATFORM_RATE_LIMITS: Record<
  SubscriptionPlatform,
  { maxRequests: number; windowMs: number }
> = {
  apple: { maxRequests: 200, windowMs: 60000 },
  google_play: { maxRequests: 200, windowMs: 60000 },
  stripe: { maxRequests: 500, windowMs: 60000 },
};

export const RATE_LIMIT_WINDOW_MS = 60000;
export const RATE_LIMIT_MAX_REQUESTS = 100;

export const DEDUP_TTL_MS = 300000;
export const DEDUP_MAX_SIZE = 10000;

export const REVENUE_CRITICAL_EVENTS: SubscriptionEventType[] = [
  "billing_issue",
  "grace_period_expired",
  "refunded",
  "revoked",
];
