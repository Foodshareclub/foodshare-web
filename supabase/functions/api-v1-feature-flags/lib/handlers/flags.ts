/**
 * Feature Flags Handler (GET /)
 *
 * User/global flag resolution through the vendor-neutral flag client
 * (t_dc34606b): `FlagClient` + `SupabaseFlagProvider` over the
 * `get_user_feature_flags` RPC with 5-minute cache. The RPC keeps the
 * `feature_flags` table as the source of truth; this handler is the
 * transport, mapping resolutions onto the established wire shape.
 */

import { type HandlerContext, ok } from "../../../_shared/api-handler.ts";
import { ServerError } from "../../../_shared/errors.ts";
import { logger } from "../../../_shared/logger.ts";
import { cache, CACHE_KEYS, CACHE_TTLS } from "../../../_shared/cache.ts";
import {
  FlagClient,
  FlagProviderError,
  type FlagResolution,
  SupabaseFlagProvider,
} from "../../../_shared/flags/index.ts";
import type { FlagsQuery } from "../schemas.ts";

/** Cached/resolved payload shape shared by the miss and hit paths. */
interface FlagsPayload {
  flags: Record<string, { enabled: boolean; config: Record<string, unknown> }>;
  context: { platform: string; appVersion: string; userHash: number };
  meta: { timestamp: string; refreshAfter: number; cacheTTL: number };
}

/** Map vendor-neutral resolutions onto the wire's per-flag shape. */
function toWireFlags(
  flags: Record<string, FlagResolution<boolean>>,
): FlagsPayload["flags"] {
  const wire: FlagsPayload["flags"] = {};
  for (const [key, resolution] of Object.entries(flags)) {
    wire[key] = {
      enabled: resolution.value,
      config: (resolution.flagMetadata?.config as Record<string, unknown>) ??
        {},
    };
  }
  return wire;
}

function payloadFrom(result: {
  flags: Record<string, FlagResolution<boolean>>;
  providerContext?: Record<string, unknown>;
}): FlagsPayload {
  const providerContext = result.providerContext ?? {};
  return {
    flags: toWireFlags(result.flags),
    context: (providerContext.context ?? {}) as FlagsPayload["context"],
    meta: (providerContext.meta ?? {}) as FlagsPayload["meta"],
  };
}

export async function handleGetFeatureFlags(
  ctx: HandlerContext<unknown, FlagsQuery>,
): Promise<Response> {
  const { supabase, userId, query, request, ctx: requestCtx } = ctx;

  const platform = request.headers.get("X-Platform") || query.platform ||
    "unknown";
  const appVersion = request.headers.get("X-App-Version") || query.version ||
    null;

  logger.info("Getting feature flags", {
    userId: userId?.substring(0, 8),
    platform,
    requestId: requestCtx?.requestId,
  });

  // Cache key: user-specific or global
  const cacheKey = userId ? CACHE_KEYS.userFeatureFlags(userId) : CACHE_KEYS.featureFlags();

  const cached = cache.get<FlagsPayload>(cacheKey);

  if (cached) {
    logger.debug("Feature flags cache hit", { cacheKey });
    return ok(
      { flags: cached.flags, context: cached.context },
      ctx,
      {
        cacheTTL: cached.meta?.cacheTTL || 60,
        uiHints: { refreshAfter: cached.meta?.refreshAfter || 300 },
      },
    );
  }

  const client = new FlagClient(new SupabaseFlagProvider(supabase));

  let payload: FlagsPayload;
  try {
    payload = payloadFrom(
      await client.resolveAll({
        targetingKey: userId || undefined,
        attributes: { platform, appVersion },
      }),
    );
  } catch (error) {
    if (error instanceof FlagProviderError) {
      logger.error("Failed to get feature flags", {
        error: error.message,
        requestId: requestCtx?.requestId,
      });
      throw new ServerError("Failed to retrieve feature flags");
    }
    throw error;
  }

  // Cache the resolved payload for 5 minutes
  cache.set(cacheKey, payload, CACHE_TTLS.featureFlags);

  return ok(
    { flags: payload.flags, context: payload.context },
    ctx,
    {
      cacheTTL: payload.meta?.cacheTTL || 60,
      uiHints: {
        refreshAfter: payload.meta?.refreshAfter || 300,
      },
    },
  );
}
