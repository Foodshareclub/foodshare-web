/**
 * Two-tier query cache for api-v1-search (t_33854d13).
 *
 * Measured baseline (prod, 7d to 2026-12-28): /api-v1-search p50 820ms over
 * ~4 requests/hour, with `cache_hit=false` on 611/611 recorded requests. The
 * per-isolate in-memory tier (`_shared/cache.ts`) cannot serve hits at that
 * traffic density: the isolate is recycled between requests, so every request
 * paid the full cold path (embedding p50 ~231ms + vector query + Postgres
 * legs). The binding constraint was tier lifetime, not the hit logic.
 *
 * This module keeps the in-memory tier as L1 (zero-cost, same-isolate repeats)
 * and adds a shared Redis L2 (Upstash, the same instance and breaker the
 * translation cache uses) so a hit survives isolate recycling:
 *
 * - L1 hit: returned as-is; `EdgeCache.get` already stamps the request's
 *   cache_hit (t_3e5f4baa / backend PR #298), so no stamp here.
 * - L2 hit: parsed, stamped via `markCacheHit()`, promoted into L1, returned.
 * - L2 miss: null; the caller computes and writes both tiers.
 *
 * Fail-open contract: Redis is an accelerator, never a dependency. Any
 * failure (breaker open, timeout, quota, malformed entry) degrades to a miss
 * and the search proceeds against the source. A cache fault must never fail
 * or distort a search response.
 *
 * Keys are the existing `getCacheKey` output (`search:{...}`), namespaced
 * with an `l2:` prefix so the Redis keyspace stays distinct from the
 * translation cache's `trans:` / `user:locale:` families.
 */

import { cache } from "../../_shared/cache.ts";
import { markCacheHit } from "../../_shared/context.ts";
import { logger } from "../../_shared/logger.ts";
import { isConfigured, notConfiguredReason } from "../../_shared/placeholder-config.ts";
import {
  redisBreaker,
  upstashCommand,
  type UpstashRedisCreds,
  UpstashUnavailableError,
} from "../../_shared/upstash-redis.ts";
import { getSecret } from "../../_shared/vault.ts";
import { QUERY_CACHE_TTL_MS, type SearchResponse } from "./types.ts";

/** Redis key namespace for this tier. */
const L2_KEY_PREFIX = "l2:";

const l2Stats = {
  hits: 0,
  misses: 0,
  sets: 0,
  errors: 0,
};

let l2Configured: boolean | null = null;
let credsPromise: Promise<UpstashRedisCreds | null> | null = null;

/**
 * Resolve Redis credentials once per isolate. Same order as the translation
 * cache: a self-hosted Redis HTTP adapter first, then the vault, then plain
 * env. Placeholder/template values are not configuration.
 */
async function resolveCreds(): Promise<UpstashRedisCreds | null> {
  const url = Deno.env.get("REDIS_HTTP_URL") ||
    (await getSecret("UPSTASH_REDIS_REST_URL")) ||
    Deno.env.get("UPSTASH_REDIS_REST_URL") ||
    Deno.env.get("UPSTASH_REDIS_URL");
  const token = Deno.env.get("REDIS_HTTP_TOKEN") ||
    (await getSecret("UPSTASH_REDIS_REST_TOKEN")) ||
    Deno.env.get("UPSTASH_REDIS_REST_TOKEN") ||
    Deno.env.get("UPSTASH_REDIS_TOKEN");

  if (!url || !token || !isConfigured(url, token)) {
    l2Configured = false;
    logger.info("Search query cache: Redis not configured, L1 only", {
      reason: notConfiguredReason(url, token),
    });
    return null;
  }
  l2Configured = true;
  return { url, token };
}

function getCreds(): Promise<UpstashRedisCreds | null> {
  credsPromise ??= resolveCreds();
  return credsPromise;
}

/**
 * Log a cache failure, except when Upstash was skipped on purpose. The
 * breaker logs its own open and close transitions, so a skipped call is
 * silent rather than one warning per request. Credential material never
 * appears in these messages (the shared client keeps it out of errors).
 */
function warnUnlessSkipped(message: string, error: unknown): void {
  if (error instanceof UpstashUnavailableError && error.skipped) {
    logger.debug(message, { skipped: true });
    return;
  }
  logger.warn(message, {
    error: error instanceof Error ? error.message : String(error),
  });
}

/**
 * Read-through cache lookup. L1 first (no network), then shared Redis.
 * Returns null on any miss or fault; never throws.
 */
export async function getQueryCache(
  key: string,
): Promise<SearchResponse | null> {
  const l1 = cache.get<SearchResponse>(key);
  if (l1) return l1;

  const creds = await getCreds();
  if (!creds) return null;

  try {
    const raw = await upstashCommand(creds, ["GET", L2_KEY_PREFIX + key]);
    if (typeof raw !== "string" || raw.length === 0) {
      l2Stats.misses++;
      return null;
    }

    const parsed = JSON.parse(raw) as SearchResponse;
    // Shape guard: an entry written by a different response shape must not
    // leak into this one. Degrade to a miss instead of serving it.
    if (!Array.isArray(parsed.results) || typeof parsed.total !== "number") {
      l2Stats.errors++;
      logger.warn("Search query cache: discarding malformed L2 entry", {
        key: key.slice(0, 120),
      });
      return null;
    }

    l2Stats.hits++;
    // L1 hits stamp inside EdgeCache.get; an L2 hit bypasses that, so stamp
    // here — otherwise metrics.api_requests.cache_hit stays false for the
    // very hits this tier exists to create (t_3e5f4baa verdict (a)).
    markCacheHit();
    // Promote into L1 so same-isolate repeats skip the network round trip.
    cache.set(key, parsed, QUERY_CACHE_TTL_MS);
    return parsed;
  } catch (error) {
    l2Stats.errors++;
    warnUnlessSkipped("Search query cache read failed", error);
    return null;
  }
}

/**
 * Write both tiers. The L2 write is awaited: an edge isolate can be frozen
 * once the response leaves, and a fire-and-forget SETEX that never runs
 * silently disables the tier for everyone. Failures degrade to "L1 only".
 */
export async function setQueryCache(
  key: string,
  value: SearchResponse,
): Promise<void> {
  cache.set(key, value, QUERY_CACHE_TTL_MS);

  const creds = await getCreds();
  if (!creds) return;

  try {
    await upstashCommand(creds, [
      "SETEX",
      L2_KEY_PREFIX + key,
      String(Math.round(QUERY_CACHE_TTL_MS / 1000)),
      JSON.stringify(value),
    ]);
    l2Stats.sets++;
  } catch (error) {
    l2Stats.errors++;
    warnUnlessSkipped("Search query cache write failed", error);
  }
}

/** Observability for the health and stats routes (additive payload fields). */
export function l2State(): Record<string, unknown> {
  return {
    configured: l2Configured,
    breaker: redisBreaker().snapshot().state,
    ...l2Stats,
  };
}

/** Test helper: forget resolved credentials and counters. */
export function resetQueryCacheForTests(): void {
  credsPromise = null;
  l2Configured = null;
  l2Stats.hits = 0;
  l2Stats.misses = 0;
  l2Stats.sets = 0;
  l2Stats.errors = 0;
}
