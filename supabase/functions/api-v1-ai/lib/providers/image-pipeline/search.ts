/**
 * imageSearch — SERP API (Google Images) crawl stage (extracted from
 * image-pipeline.ts; behavior-preserving).
 */

import { ServerError, ValidationError } from "../../../../_shared/errors.ts";
import { logger } from "../../../../_shared/logger.ts";
import { getSecret } from "../../../../_shared/vault.ts";
import { generateCacheKey, getCachedResult, setCachedResult } from "../../cache.ts";
import { type ImageCandidate, type ImageSearchInput, type ImageSearchResult } from "./types.ts";

// =============================================================================
// imageSearch — SERP API Google Image Search
// =============================================================================

export async function imageSearch(
  input: ImageSearchInput,
  // deno-lint-ignore no-explicit-any
  supabase: any,
  beforeCloudRequest?: () => Promise<void>,
): Promise<ImageSearchResult> {
  const serpKey = (await getSecret("SERPAPI_API_KEY")) || Deno.env.get("SERPAPI_API_KEY");
  if (!serpKey) throw new ServerError("Missing SERPAPI_API_KEY");

  if (!input.name?.trim()) throw new ValidationError("name is required");

  // Build the search query: specific name + location for precision
  const location = [input.city, input.state].filter(Boolean).join(", ");
  const typeLabel = input.post_type === "fridge" ? "community fridge" : "food bank";
  const query = location ? `${input.name} ${typeLabel} ${location}` : `${input.name} ${typeLabel}`;

  // Cache check (SERP rate limit: 100 req/day free tier)
  const cacheKey = generateCacheKey("imageSearch", query, { max: input.max_results || 10 });
  const cached = await getCachedResult(cacheKey, supabase);
  if (cached) {
    return cached.result as ImageSearchResult;
  }

  const params = new URLSearchParams({
    engine: "google_images",
    q: query,
    api_key: serpKey,
    num: String(Math.min(input.max_results || 10, 20)),
    safe: "active",
    // Prefer real photographs over illustrations/stock
    tbs: "itp:photo",
  });

  await beforeCloudRequest?.();
  const resp = await fetch(`https://serpapi.com/search.json?${params}`, {
    signal: AbortSignal.timeout(15_000),
  });

  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    logger.warn("SERP API error", { status: resp.status, body: text.slice(0, 200) });
    // Fallback: broader query without the specific name
    if (location && resp.status === 429) {
      throw new ServerError("SERP rate limit exceeded — retry later");
    }
    throw new ServerError(`SERP API returned ${resp.status}`);
  }

  const data = await resp.json();
  const images = data.images_results || [];

  const candidates: ImageCandidate[] = images
    .filter((img: Record<string, unknown>) => img.original && typeof img.original === "string")
    .slice(0, input.max_results || 10)
    .map((img: Record<string, unknown>) => ({
      url: img.original as string,
      thumbnail: (img.thumbnail as string) || undefined,
      title: (img.title as string) || undefined,
      source: (img.source as string) || undefined,
      width: (img.original_width as number) || undefined,
      height: (img.original_height as number) || undefined,
    }));

  const result: ImageSearchResult = {
    candidates,
    query,
    total_found: images.length,
  };

  // Cache for 24h (SERP results are stable)
  await setCachedResult(cacheKey, result, supabase);

  logger.info("imageSearch complete", { query, found: candidates.length });
  return result;
}
