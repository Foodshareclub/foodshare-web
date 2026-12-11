import type { HandlerContext } from "./api-handler.ts";
import { paginated } from "./handler/responses.ts";
import { logger } from "./logger.ts";
import { cache } from "./cache.ts";
import { parseFloatSafe, parseFloatSafeWithBounds, parseIntSafe } from "./validation-rules.ts";
import { decodeCursor, encodeCursor, normalizeLimit } from "./pagination.ts";
import { fuzzProductListCoordinates } from "./product-location-fuzzer.ts";
import type { ListQuery } from "./product-list-query.ts";
import { fetchNearbyProducts } from "./product-nearby-products.ts";
import { transformProduct } from "./product-transformers.ts";

// Only anonymous catalog reads are safe for shared caches. The browser may
// reuse a list for 30s; the edge may reuse it for 60s and refresh it in the
// background for another 120s. Authenticated requests fall back to the
// response adapter's `private, no-store`.
const PUBLIC_LIST_CACHE = {
  maxAge: 30,
  sMaxAge: 60,
  staleWhileRevalidate: 120,
};
// Keep this within the get_nearby_posts keyset RPC limit.
const MAX_NEARBY_RADIUS_KM = 805;

export async function listProducts(
  ctx: HandlerContext<unknown, ListQuery>,
): Promise<Response> {
  const { supabase, userId: authUserId, query } = ctx;
  // A bearer header must never share a cache entry, even if token validation
  // ultimately rejects it or treats it as anonymous. The edge bypass rule
  // matches the header; the origin uses the same signal here.
  const carriesAuthHeader = Boolean(ctx.headers?.get("authorization"));
  const refreshRequested = ctx.headers?.get("cache-control")?.split(",").some((directive) => {
    const value = directive.trim().toLowerCase();
    return value === "no-cache" || value === "max-age=0";
  });
  const responseCache = authUserId || carriesAuthHeader || refreshRequested
    ? undefined
    : PUBLIC_LIST_CACHE;

  // The validated query identifies the public listing owner to filter by.
  // Authentication separately determines coordinate privacy; an owner filter
  // must never grant the viewer that owner's privileges.
  const ownerFilter = query.userId;

  const cacheKey = `products:list:${ownerFilter ?? "all"}:${JSON.stringify(query)}`;
  interface CachedListResult {
    items: Record<string, unknown>[];
    total: number;
    nextCursor: string | null;
    limit: number;
  }
  const cached = refreshRequested ? undefined : cache.get<CachedListResult>(cacheKey);
  if (cached) {
    const fuzzedCachedItems = fuzzProductListCoordinates(
      cached.items,
      authUserId,
    );
    return paginated(fuzzedCachedItems, ctx, {
      offset: 0,
      limit: cached.limit,
      total: cached.total,
      nextCursor: cached.nextCursor,
    }, responseCache);
  }

  const limit = normalizeLimit(parseIntSafe(query.limit, 20));
  const postType = query.postType;
  const categoryId = query.categoryId ? parseIntSafe(query.categoryId) : undefined;
  const lat = query.lat ? parseFloatSafe(query.lat) : undefined;
  const lng = query.lng ? parseFloatSafe(query.lng) : undefined;
  const radius = parseFloatSafeWithBounds(
    query.radiusKm || query.radius,
    0.1,
    MAX_NEARBY_RADIUS_KM,
    10,
  );

  // The iOS directory uses offsets when browsing pantries without a location.
  const directoryOffset = postType === "pantry" && lat === undefined && !query.cursor
    ? Math.max(0, Math.min(100_000, parseIntSafe(query.offset, 0)))
    : 0;

  let dbQuery;
  let isDistanceSorted = false;
  let offset = 0;

  if (lat !== undefined && lng !== undefined) {
    isDistanceSorted = true;
    if (query.cursor) {
      const parsedInt = parseIntSafe(query.cursor, -1);
      if (parsedInt !== -1) {
        offset = parsedInt;
      }
    }

    dbQuery = fetchNearbyProducts(supabase, {
      lat,
      lng,
      radiusKm: radius,
      limit,
      offset: Math.max(0, offset),
      postType,
      categoryId,
      userId: ownerFilter,
    }).then((data) => ({ data, error: null, count: null }));
  } else {
    const compositeCursor = query.cursor ? decodeCursor(query.cursor) : null;

    dbQuery = supabase
      .from("posts_with_location")
      .select("*", { count: "exact" })
      .eq("is_active", true)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });
    dbQuery = directoryOffset > 0
      ? dbQuery.range(directoryOffset, directoryOffset + limit)
      : dbQuery.limit(limit + 1);

    if (postType) {
      dbQuery = dbQuery.eq("post_type", postType);
    }

    if (categoryId) {
      dbQuery = dbQuery.eq("category_id", categoryId);
    }

    if (ownerFilter) {
      dbQuery = dbQuery.eq("profile_id", ownerFilter);
    }

    if (compositeCursor) {
      dbQuery = dbQuery.or(
        `created_at.lt.${compositeCursor.timestamp},and(created_at.eq.${compositeCursor.timestamp},id.lt.${compositeCursor.id})`,
      );
    }
  }

  const { data, error, count } = await dbQuery;

  if (error) {
    logger.error("Failed to list products", new Error(error.message));
    throw error;
  }

  const items = data || [];
  const hasMore = items.length > limit;
  const resultItems = hasMore ? items.slice(0, -1) : items;

  let nextCursor: string | null = null;
  if (hasMore) {
    if (isDistanceSorted) {
      nextCursor = String(offset + limit);
    } else {
      const lastItem = resultItems[resultItems.length - 1];
      if (lastItem) {
        nextCursor = encodeCursor({
          timestamp: lastItem.created_at,
          id: String(lastItem.id),
        });
      }
    }
  }

  const transformedItems = resultItems.map(transformProduct);

  cache.set(cacheKey, {
    items: transformedItems,
    total: count || resultItems.length,
    nextCursor,
    limit,
  }, 60_000);

  const fuzzedItems = fuzzProductListCoordinates(transformedItems, authUserId);

  return paginated(
    fuzzedItems,
    ctx,
    {
      offset: 0,
      limit,
      total: count || resultItems.length,
      nextCursor,
    },
    responseCache,
  );
}
