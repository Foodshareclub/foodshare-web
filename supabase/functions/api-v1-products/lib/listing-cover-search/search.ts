/** Cover search orchestration: deterministic fallback and AI-assisted ranking. */

import { EnrichCloudBudgetExhausted } from "../../../_shared/ai-budget.ts";
import { ServiceUnavailableError } from "../../../_shared/errors.ts";
import { getSecret, getSecretSync } from "../../../_shared/vault.ts";
import type { CoverInput } from "../listing-cover.ts";
import { coverSearchContext } from "../../../_shared/cover-search-context.ts";
import { COVER_SEARCH_MODEL } from "./constants.ts";
import { neutralCategoryCandidates, searchCommons } from "./commons.ts";
import { buildDeterministicQueries, categoryQueries } from "./queries.ts";
import { aiJson, CoverRelevanceRateLimitError, MATCH_SCHEMA, QUERY_SCHEMA } from "./relevance.ts";
import { matchedCandidate, scoreCandidate } from "./ranking.ts";
import { matchesLocationName, requiresNamedLocation } from "./text.ts";
import type { ReferenceCandidate, ReferenceMatch, RelevanceResult } from "./types.ts";

const matchCache = new Map<string, { selection: RelevanceResult; expiresAt: number }>();
const MATCH_CACHE_TTL_MS = 5 * 60_000;
const MATCH_CACHE_MAX_ENTRIES = 100;

export async function searchListingReferenceDeterministic(
  input: CoverInput,
  send: typeof fetch,
  signal?: AbortSignal,
): Promise<ReferenceMatch> {
  const { queries, categoryOnly } = buildDeterministicQueries(input);
  // Category-only rows rotate through the widened pool so the two license
  // passes draw distinct queries; subject rows keep both passes on their
  // listing-specific queries.
  const passQueries = categoryOnly
    ? [queries.slice(0, 3), queries.slice(3, 6)]
    : [queries.slice(0, 3), queries.slice(0, 3)];
  const attempts = [false, true].flatMap((includePublicDomain, pass) =>
    passQueries[pass].map((query) => ({ query, includePublicDomain }))
  );

  for (const { query, includePublicDomain } of attempts) {
    const found = await searchCommons(query, send, signal, includePublicDomain);
    const rawCandidates = categoryOnly ? neutralCategoryCandidates(found, input.postType) : found;
    if (!rawCandidates.length) continue;

    // Filter out already-used candidates to avoid fake/reused duplicate covers across listings
    const candidates = rawCandidates.filter((c) =>
      !input.excludePageIds?.includes(c.pageId) &&
      !input.excludeUrls?.includes(c.imageUrl) &&
      (!requiresNamedLocation(input) || matchesLocationName(c, input.title))
    );
    if (!candidates.length) continue;

    let topCandidate: ReferenceCandidate | null = null;
    let topScore = -1;
    for (const candidate of candidates) {
      const score = scoreCandidate(candidate, input);
      if (score > topScore) {
        topScore = score;
        topCandidate = candidate;
      }
    }

    if (topCandidate && (topScore >= 2 || (categoryOnly && topScore >= 0))) {
      const confidence = Math.min(
        0.99,
        Math.max(0.85, 0.82 + (topScore > 0 ? topScore * 0.015 : 0.05)),
      );
      return {
        candidate: topCandidate,
        query,
        confidence,
        scope: categoryOnly ? "category" : "subject",
        model: "commons-search-v1",
      };
    }
  }

  throw new ServiceUnavailableError(
    "No sufficiently relevant licensed cover found; please upload a photo or retry",
    30_000,
  );
}

export async function searchListingReference(
  input: CoverInput,
  options: {
    apiKey?: string;
    fetch?: typeof fetch;
    timeoutMs?: number;
    beforeCloudRequest?: () => Promise<void>;
  } = {},
): Promise<ReferenceMatch> {
  const send = options.fetch ?? fetch;
  const signal = AbortSignal.timeout(options.timeoutMs ?? 35_000);
  try {
    const studioUrl = getSecretSync("LOCAL_AI_BASE_URL")?.replace(/\/+$/, "");
    const studioKey = getSecretSync("LOCAL_AI_API_KEY");
    const studioModel = getSecretSync("LOCAL_AI_MODEL");
    const studio = studioUrl && studioKey && studioModel
      ? { url: studioUrl, apiKey: studioKey, model: studioModel }
      : undefined;
    const apiKey = options.apiKey ??
      (await getSecret("GROQ_API_KEY")) ?? Deno.env.get("GROQ_API_KEY");
    if (!studio && !apiKey) {
      return await searchListingReferenceDeterministic(input, send, signal);
    }
    const context = JSON.parse(coverSearchContext(input));
    const { decision } = await aiJson(
      "Make a concise English Wikimedia image search query describing the objects or public place in the listing. Use both title and description, in any language. Never infer an item from a person's name. If no specific object is supported, set categoryOnly=true and search for a neutral reference for the listing category (for vague food/wanted listings use food basket). Otherwise categoryOnly=false. Also provide fallbackQuery: a broader one- or two-word search for the same supported subject, without changing to an unrelated subject. Do not add artistic style, brands, people or unsupported attributes.",
      context,
      QUERY_SCHEMA,
      apiKey,
      studio,
      send,
      signal,
      options.beforeCloudRequest,
    );
    const proposed = decision as {
      query?: unknown;
      fallbackQuery?: unknown;
      categoryOnly?: unknown;
    };
    if (
      typeof proposed?.query !== "string" || proposed.query.trim().length < 2 ||
      proposed.query.length > 120 || typeof proposed.categoryOnly !== "boolean"
    ) {
      throw new ServiceUnavailableError(
        "Cover search context was invalid",
        30_000,
      );
    }
    const categoryPool = categoryQueries(input.postType);
    const queries = proposed.categoryOnly ? categoryPool : [proposed.query.trim()];
    if (
      !proposed.categoryOnly && typeof proposed.fallbackQuery === "string" &&
      proposed.fallbackQuery.trim().length >= 2 &&
      proposed.fallbackQuery.length <= 120 &&
      !queries.includes(proposed.fallbackQuery.trim())
    ) queries.push(proposed.fallbackQuery.trim());
    // Preserve the fast CC0 path, then admit verified public-domain photos
    // when the narrow category search cannot supply a suitable subject.
    // Category-only rows rotate two pool queries per license pass; subject
    // rows keep both passes on the model's query (+ fallback).
    const attempts = [false, true].flatMap((includePublicDomain, pass) =>
      (proposed.categoryOnly ? categoryPool.slice(pass * 2, pass * 2 + 2) : queries.slice(0, 2))
        .map((query) => ({ query, includePublicDomain }))
    );
    for (const { query, includePublicDomain } of attempts) {
      const found = await searchCommons(
        query,
        send,
        signal,
        includePublicDomain,
      );
      const rawCandidates = proposed.categoryOnly
        ? neutralCategoryCandidates(found, input.postType)
        : found;
      if (!rawCandidates.length) continue;

      // Filter out already-used candidates to avoid fake/reused duplicate covers across listings
      const candidates = rawCandidates.filter((c) =>
        !input.excludePageIds?.includes(c.pageId) &&
        !input.excludeUrls?.includes(c.imageUrl) &&
        (!requiresNamedLocation(input) || matchesLocationName(c, input.title))
      );
      if (!candidates.length) continue;

      const rankingData = {
        listing: proposed.categoryOnly ? { category: input.postType } : context,
        categoryOnly: proposed.categoryOnly,
        candidates: candidates.map((c) => ({
          pageId: c.pageId,
          title: c.title,
          caption: c.caption,
          imageUrl: c.imageUrl,
          license: c.license,
        })),
      };
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(
          JSON.stringify({
            model: COVER_SEARCH_MODEL,
            studioModel: studio?.model,
            query,
            data: rankingData,
          }),
        ),
      );
      const cacheKey = [...new Uint8Array(digest)].map((v) => v.toString(16).padStart(2, "0")).join(
        "",
      );
      const cached = matchCache.get(cacheKey);
      if (cached && cached.expiresAt <= Date.now()) matchCache.delete(cacheKey);
      const selected = cached && cached.expiresAt > Date.now() ? cached.selection : await aiJson(
        "Select the closest relevant REFERENCE image for the listing using the candidate titles and descriptions. It is not a photograph of the actual listed item. Match the explicit subject and intent; never choose an unrelated item, logo, person, meme or misleading branded product. For categoryOnly food/wanted listings choose only neutral mixed groceries; never a specific dish, single food item, prepared meal, branded sign or another organisation's vehicle. If no suitable neutral candidate exists, return null. If no candidate is clearly relevant, return pageId=null with low confidence. Confidence >=0.8 requires clear supporting evidence. Only use a pageId from the supplied candidates.",
        rankingData,
        MATCH_SCHEMA,
        apiKey,
        studio,
        send,
        signal,
        options.beforeCloudRequest,
      );
      // Licenses/candidates are refreshed before every lookup; a cached model
      // choice cannot bypass the current metadata and relevance gates.
      const match = matchedCandidate(candidates, selected.decision);
      if (match) {
        if (!cached || cached.expiresAt <= Date.now()) {
          if (matchCache.size >= MATCH_CACHE_MAX_ENTRIES) {
            const first = matchCache.keys().next().value;
            if (first) matchCache.delete(first);
          }
          matchCache.set(cacheKey, {
            selection: selected,
            expiresAt: Date.now() + MATCH_CACHE_TTL_MS,
          });
        }
        return {
          ...match,
          query,
          scope: proposed.categoryOnly ? "category" : "subject",
          model: selected.model,
        };
      }
    }
    throw new ServiceUnavailableError(
      "No sufficiently relevant licensed cover found; please upload a photo or retry",
      30_000,
    );
  } catch (error) {
    if (
      (error instanceof CoverRelevanceRateLimitError ||
        error instanceof EnrichCloudBudgetExhausted) &&
      !signal.aborted
    ) {
      try {
        return await searchListingReferenceDeterministic(input, send, signal);
      } catch {
        // Preserve provider retry guidance when Commons cannot establish a match.
      }
    }
    if (error instanceof ServiceUnavailableError || error instanceof EnrichCloudBudgetExhausted) {
      throw error;
    }
    throw new ServiceUnavailableError(
      "Cover search is temporarily unavailable; please retry",
      30_000,
    );
  }
}
