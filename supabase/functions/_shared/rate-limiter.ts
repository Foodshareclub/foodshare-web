/**
 * Rate Limiter
 *
 * Enterprise-grade rate limiting with support for:
 * - In-memory rate limiting (fast, single-instance)
 * - Distributed rate limiting (database-backed, multi-instance)
 * - Multiple key strategies (IP, user, device, custom)
 * - Sliding window algorithm
 * - Configurable response behavior
 *
 * @module rate-limiter
 */

import { getSupabaseClient } from "./supabase.ts";
import { RateLimitError } from "./errors.ts";
import { logger } from "./logger.ts";
import { getClientIp } from "./request-ip.ts";

// =============================================================================
// Types
// =============================================================================

export interface RateLimitConfig {
  /** Maximum requests allowed in window */
  limit: number;
  /** Time window in milliseconds */
  windowMs: number;
  /** Use distributed store (database) vs in-memory */
  distributed?: boolean;
  /** Key prefix for namespacing */
  keyPrefix?: string;
}

export interface RateLimitResult {
  /** Whether the request is allowed */
  allowed: boolean;
  /** Remaining requests in current window */
  remaining: number;
  /** When the window resets (Unix timestamp ms) */
  resetAt: number;
  /** Time until window resets (ms) */
  retryAfterMs: number;
}

export interface RateLimitInfo {
  limit: number;
  remaining: number;
  resetAt: number;
}

// =============================================================================
// In-Memory Store (Single Instance)
// =============================================================================

interface MemoryEntry {
  count: number;
  resetAt: number;
}

const memoryStore = new Map<string, MemoryEntry>();
// A cap keeps a burst of unique keys (for example, spoofed client addresses)
// from growing the process map without bound between cleanup passes.
const MAX_MEMORY_ENTRIES = 10_000;

// Expired entries are removed lazily at most once a minute. A module-level
// interval would outlive the request and leak into test isolates.
const CLEANUP_INTERVAL = 60000; // 1 minute
let lastCleanupAt = 0;

function cleanupExpired(now: number) {
  if (now - lastCleanupAt < CLEANUP_INTERVAL) return;
  lastCleanupAt = now;
  for (const [key, entry] of memoryStore.entries()) {
    if (entry.resetAt < now) {
      memoryStore.delete(key);
    }
  }
}

/**
 * Check rate limit using in-memory store
 * Fast but not suitable for distributed environments
 */
export function checkMemoryRateLimit(
  key: string,
  config: RateLimitConfig,
): RateLimitResult {
  const now = Date.now();
  cleanupExpired(now);
  const fullKey = config.keyPrefix ? `${config.keyPrefix}:${key}` : key;
  const existing = memoryStore.get(fullKey);

  // Window expired or first request
  if (!existing || existing.resetAt < now) {
    const resetAt = now + config.windowMs;
    if (memoryStore.size >= MAX_MEMORY_ENTRIES) {
      const oldestKey = memoryStore.keys().next().value;
      if (oldestKey) memoryStore.delete(oldestKey);
    }
    memoryStore.set(fullKey, { count: 1, resetAt });
    return {
      allowed: true,
      remaining: config.limit - 1,
      resetAt,
      retryAfterMs: 0,
    };
  }

  // Within window, check limit
  if (existing.count >= config.limit) {
    const retryAfterMs = existing.resetAt - now;
    return {
      allowed: false,
      remaining: 0,
      resetAt: existing.resetAt,
      retryAfterMs,
    };
  }

  // Increment and allow
  existing.count++;
  return {
    allowed: true,
    remaining: config.limit - existing.count,
    resetAt: existing.resetAt,
    retryAfterMs: 0,
  };
}

// =============================================================================
// Distributed Store (Database-backed)
// =============================================================================

// Service role client from shared singleton (./supabase.ts)

/**
 * RPC call shape used by the distributed limiter. Tests inject a fake; the
 * default is the shared service-role client.
 */
export type RateLimitRpc = (args: {
  p_key: string;
  p_limit: number;
  p_window_ms: number;
}) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

/**
 * Local limiter used when the distributed store cannot answer.
 *
 * The previous behavior failed completely open: a database error meant every
 * request was allowed, so an outage silently disabled rate limiting for every
 * endpoint. The in-memory window still enforces the configured limit on this
 * instance, which keeps abuse bounded while the database recovers.
 */
function memoryFallback(
  key: string,
  config: RateLimitConfig,
  reason: string,
  cause?: Error,
): RateLimitResult {
  logger.error(
    "Distributed rate limit unavailable; using in-memory fallback",
    cause,
    { key, reason },
  );
  // `checkMemoryRateLimit` applies `keyPrefix` itself, so pass the raw key.
  return checkMemoryRateLimit(key, config);
}

/**
 * Check rate limit using distributed database store
 * Suitable for multi-instance deployments
 *
 * Requires the following RPC function:
 * ```sql
 * CREATE OR REPLACE FUNCTION check_rate_limit(
 *   p_key TEXT,
 *   p_limit INTEGER,
 *   p_window_ms BIGINT
 * ) RETURNS JSONB AS $$
 * DECLARE
 *   v_now BIGINT := EXTRACT(EPOCH FROM NOW()) * 1000;
 *   v_window_start BIGINT := v_now - p_window_ms;
 *   v_count INTEGER;
 *   v_reset_at BIGINT;
 * BEGIN
 *   -- Clean old entries and count current
 *   DELETE FROM rate_limit_entries
 *   WHERE key = p_key AND created_at < v_window_start;
 *
 *   SELECT COUNT(*) INTO v_count
 *   FROM rate_limit_entries
 *   WHERE key = p_key AND created_at >= v_window_start;
 *
 *   IF v_count >= p_limit THEN
 *     SELECT MIN(created_at) + p_window_ms INTO v_reset_at
 *     FROM rate_limit_entries
 *     WHERE key = p_key AND created_at >= v_window_start;
 *
 *     RETURN jsonb_build_object(
 *       'allowed', false,
 *       'remaining', 0,
 *       'reset_at', v_reset_at,
 *       'retry_after_ms', v_reset_at - v_now
 *     );
 *   END IF;
 *
 *   -- Insert new entry
 *   INSERT INTO rate_limit_entries (key, created_at)
 *   VALUES (p_key, v_now);
 *
 *   RETURN jsonb_build_object(
 *     'allowed', true,
 *     'remaining', p_limit - v_count - 1,
 *     'reset_at', v_now + p_window_ms,
 *     'retry_after_ms', 0
 *   );
 * END;
 * $$ LANGUAGE plpgsql;
 * ```
 */
export async function checkDistributedRateLimit(
  key: string,
  config: RateLimitConfig,
  rpc: RateLimitRpc = async (args) => {
    const { data, error } = await getSupabaseClient().rpc(
      "check_rate_limit",
      args,
    );
    return { data, error };
  },
): Promise<RateLimitResult> {
  const fullKey = config.keyPrefix ? `${config.keyPrefix}:${key}` : key;

  try {
    const { data, error } = await rpc({
      p_key: fullKey,
      p_limit: config.limit,
      p_window_ms: config.windowMs,
    });

    if (error) {
      return memoryFallback(key, config, "rpc_error", new Error(error.message));
    }

    // A successful call that matched no row is `{ data: null, error: null }`.
    // Reaching the field access below with a null `data` threw a TypeError that
    // the catch turned into a fail-open anyway, so the limiter was disabled
    // silently and logged under the misleading reason "Rate limit error".
    // A missing or unusable verdict now uses the local window, so availability
    // does not depend on the database being able to answer the RPC.
    //
    // `check_rate_limit` is overloaded three times in PostgreSQL, so the
    // generated return type is a union that also admits the scalar shapes a
    // `RETURNS TABLE` overload can produce. Anything that is not an object is
    // therefore not a limiter verdict, and reading `.allowed` off it would yield
    // undefined — which is falsy, so a blocked request would have been let
    // through. Reject the shape rather than the truthiness.
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return memoryFallback(key, config, "missing_verdict");
    }

    // The shape check above proves `data` is an object; it says nothing
    // about what is inside it. `check_rate_limit` is a union of overload
    // shapes, so its fields arrive as untyped JSON: a verdict that is
    // missing a field would carry `undefined` into a `number`, and a
    // verdict whose `allowed` is missing would be falsy -- a blocked
    // request let through. Read the four fields and check them.
    const verdict = data as Record<string, unknown>;
    const allowed = verdict.allowed;
    const remaining = verdict.remaining;
    const resetAt = verdict.reset_at;
    const retryAfterMs = verdict.retry_after_ms;

    if (
      typeof allowed !== "boolean" ||
      typeof remaining !== "number" ||
      typeof resetAt !== "number" ||
      typeof retryAfterMs !== "number"
    ) {
      return memoryFallback(key, config, "invalid_verdict");
    }

    return { allowed, remaining, resetAt, retryAfterMs };
  } catch (error) {
    return memoryFallback(
      key,
      config,
      "rpc_exception",
      error instanceof Error ? error : new Error(String(error)),
    );
  }
}

// =============================================================================
// Unified Rate Limit Check
// =============================================================================

/**
 * Check rate limit using configured store
 */
export async function checkRateLimit(
  key: string,
  config: RateLimitConfig,
): Promise<RateLimitResult> {
  if (config.distributed) {
    return checkDistributedRateLimit(key, config);
  }
  return checkMemoryRateLimit(key, config);
}

/**
 * Check rate limit and throw RateLimitError if exceeded
 */
export async function enforceRateLimit(
  key: string,
  config: RateLimitConfig,
): Promise<RateLimitInfo> {
  const result = await checkRateLimit(key, config);

  if (!result.allowed) {
    throw new RateLimitError("Rate limit exceeded", result.retryAfterMs);
  }

  return {
    limit: config.limit,
    remaining: result.remaining,
    resetAt: result.resetAt,
  };
}

// =============================================================================
// Key Generators
// =============================================================================

/**
 * Generate rate limit key from IP address
 */
export function keyByIp(request: Request, prefix?: string): string {
  const ip = getClientIp(request);
  return prefix ? `${prefix}:ip:${ip}` : `ip:${ip}`;
}

/**
 * Generate rate limit key from user ID
 */
export function keyByUser(userId: string, prefix?: string): string {
  return prefix ? `${prefix}:user:${userId}` : `user:${userId}`;
}

/**
 * Generate rate limit key from device ID
 */
export function keyByDevice(request: Request, prefix?: string): string {
  const deviceId = request.headers.get("x-device-id") ||
    request.headers.get("x-client-id") ||
    getClientIp(request);
  return prefix ? `${prefix}:device:${deviceId}` : `device:${deviceId}`;
}

/**
 * Generate composite key from multiple identifiers
 */
export function keyComposite(parts: string[], prefix?: string): string {
  const key = parts.join(":");
  return prefix ? `${prefix}:${key}` : key;
}

// =============================================================================
// Response Headers
// =============================================================================

/**
 * Add rate limit headers to response
 */
export function addRateLimitHeaders(
  headers: Record<string, string>,
  info: RateLimitInfo,
): Record<string, string> {
  return {
    ...headers,
    "X-RateLimit-Limit": String(info.limit),
    "X-RateLimit-Remaining": String(info.remaining),
    "X-RateLimit-Reset": String(Math.ceil(info.resetAt / 1000)),
  };
}

/**
 * Create rate limit exceeded response with proper headers
 */
export function rateLimitResponse(
  result: RateLimitResult,
  config: RateLimitConfig,
  corsHeaders: Record<string, string>,
): Response {
  const retryAfterSec = Math.ceil(result.retryAfterMs / 1000);

  return new Response(
    JSON.stringify({
      success: false,
      error: {
        code: "RATE_LIMIT_EXCEEDED",
        message: "Too many requests. Please try again later.",
        details: {
          retryAfterMs: result.retryAfterMs,
          retryAfterSec,
        },
      },
      meta: {
        requestId: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        responseTime: 0,
      },
    }),
    {
      status: 429,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Retry-After": String(retryAfterSec),
        "X-RateLimit-Limit": String(config.limit),
        "X-RateLimit-Remaining": "0",
        "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
      },
    },
  );
}

// =============================================================================
// Preset Configurations
// =============================================================================

export const RateLimitPresets = {
  /** Standard API rate limit: 100 req/min */
  standard: { limit: 100, windowMs: 60000 } as RateLimitConfig,

  /** Strict rate limit for auth endpoints: 10 req/min */
  auth: { limit: 10, windowMs: 60000 } as RateLimitConfig,

  /** Very strict for sensitive operations: 5 req/min */
  sensitive: { limit: 5, windowMs: 60000 } as RateLimitConfig,

  /** Relaxed for read-heavy endpoints: 300 req/min */
  relaxed: { limit: 300, windowMs: 60000 } as RateLimitConfig,

  /** Burst-friendly: 50 req/10sec */
  burst: { limit: 50, windowMs: 10000 } as RateLimitConfig,

  /** Hourly limit: 1000 req/hour */
  hourly: { limit: 1000, windowMs: 3600000 } as RateLimitConfig,

  /** Daily limit: 10000 req/day */
  daily: { limit: 10000, windowMs: 86400000 } as RateLimitConfig,
} as const;
