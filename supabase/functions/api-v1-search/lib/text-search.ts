/**
 * Text and fuzzy search implementations.
 */

import { logger } from "../../_shared/logger.ts";
import { AppError } from "../../_shared/errors.ts";
import {
  escapePostgresLike,
  filterByDistance,
  normalizeQuery,
  sanitizeInput,
  type SearchFilters,
  type SearchResultItem,
  transformPostsToResults,
} from "./types.ts";

// =============================================================================
// Narrow Supabase client shapes
// =============================================================================
//
// Callers pass the shared `SupabaseClient` built in `_shared`, so each
// function declares only the PostgREST chain it actually uses. The client
// parameter is `unknown`, asserted once to the narrow interface: postgrest-js
// filter builders return `this` and carry generic signatures, so a structural
// description of the chain does not check against the real client. Every
// `data` payload crossing the boundary is still runtime-narrowed below.

export type TextSearchQueryError = {
  message: string;
  [key: string]: unknown;
};

export interface TextSearchQueryResult {
  data: unknown;
  error: TextSearchQueryError | null;
  count: number | null;
}

export interface TextSearchQueryBuilder extends PromiseLike<TextSearchQueryResult> {
  eq(column: string, value: unknown): TextSearchQueryBuilder;
  in(column: string, values: readonly unknown[]): TextSearchQueryBuilder;
  gte(column: string, value: string): TextSearchQueryBuilder;
  ilike(column: string, value: string): TextSearchQueryBuilder;
  or(filter: string): TextSearchQueryBuilder;
  order(column: string, options: { ascending: boolean }): TextSearchQueryBuilder;
  range(from: number, to: number): TextSearchQueryBuilder;
  textSearch(
    column: string,
    query: string,
    options: { type: string; config: string },
  ): TextSearchQueryBuilder;
  maybeSingle(): PromiseLike<{ data: unknown; error: TextSearchQueryError | null }>;
}

export interface TextSearchTableBuilder {
  select(columns: string, options?: { count: string }): TextSearchQueryBuilder;
}

export interface TextSearchClient {
  from(table: string): TextSearchTableBuilder;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isPostRowArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.every(isRecord);
}

function isCategoryIdRow(value: unknown): value is { id: number } {
  return isRecord(value) && typeof value.id === "number";
}

// =============================================================================
// Text Search (PostgreSQL full-text with ILIKE fallback)
// =============================================================================

export async function textSearch(
  supabase: unknown,
  query: string,
  limit: number,
  offset: number,
  filters?: SearchFilters,
): Promise<{ results: SearchResultItem[]; total: number }> {
  const client = supabase as TextSearchClient;
  const normalizedQuery = normalizeQuery(query);

  let queryBuilder = client
    .from("posts_with_location")
    .select(
      `id, post_name, post_slug, post_description, post_address, post_type, category_id, images, latitude, longitude, coordinates_approximate, categories(name), profile_id, created_at, is_active`,
      { count: "exact" },
    )
    .eq("is_active", true)
    .eq("is_arranged", false);

  if (filters?.categoryIds?.length) {
    queryBuilder = queryBuilder.in("category_id", filters.categoryIds);
  }

  if (filters?.category) {
    const { data: categoryData } = await client
      .from("categories")
      .select("id")
      .ilike("name", filters.category)
      .maybeSingle();
    if (isCategoryIdRow(categoryData)) {
      queryBuilder = queryBuilder.eq("category_id", categoryData.id);
    }
  }

  if (filters?.profileId) {
    queryBuilder = queryBuilder.eq("profile_id", filters.profileId);
  }

  if (filters?.maxAgeHours) {
    const cutoffDate = new Date(
      Date.now() - filters.maxAgeHours * 60 * 60 * 1000,
    );
    queryBuilder = queryBuilder.gte("created_at", cutoffDate.toISOString());
  }

  // Try PostgreSQL full-text search first, fall back to ILIKE
  try {
    const { data, error, count } = await queryBuilder
      .textSearch("post_name", normalizedQuery, {
        type: "websearch",
        config: "english",
      })
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (!error && isPostRowArray(data) && data.length > 0) {
      const results = transformPostsToResults(data);
      const filteredResults = filters?.location
        ? filterByDistance(results, filters.location)
        : results;
      return {
        results: filteredResults,
        total: count || filteredResults.length,
      };
    }
  } catch (ftsError) {
    logger.warn("Full-text search failed, falling back to ILIKE", {
      error: ftsError instanceof Error ? ftsError.message : String(ftsError),
    });
  }

  // Fallback to ILIKE with properly escaped query
  const escapedQuery = escapePostgresLike(normalizedQuery);
  const { data: fallbackData, error: fallbackError, count } = await client
    .from("posts_with_location")
    .select(
      `id, post_name, post_slug, post_description, post_address, post_type, category_id, images, latitude, longitude, coordinates_approximate, categories(name), profile_id, created_at`,
      { count: "exact" },
    )
    .eq("is_active", true)
    .eq("is_arranged", false)
    .or(
      `post_name.ilike.%${escapedQuery}%,post_description.ilike.%${escapedQuery}%`,
    )
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (fallbackError) {
    logger.error("Text search failed", fallbackError);
    throw new AppError("Search temporarily unavailable", "SEARCH_ERROR", 503);
  }

  const results = transformPostsToResults(
    isPostRowArray(fallbackData) ? fallbackData : [],
  );
  const filteredResults = filters?.location ? filterByDistance(results, filters.location) : results;
  return { results: filteredResults, total: count || filteredResults.length };
}

// =============================================================================
// Fuzzy Search (ILIKE pattern matching)
// =============================================================================

export async function fuzzySearch(
  supabase: unknown,
  query: string,
  limit: number,
  offset: number,
  filters?: SearchFilters,
): Promise<{ results: SearchResultItem[]; total: number }> {
  const client = supabase as TextSearchClient;
  const escapedQuery = escapePostgresLike(sanitizeInput(query));

  let queryBuilder = client
    .from("posts_with_location")
    .select(
      `id, post_name, post_slug, post_description, post_address, post_type, category_id, images, latitude, longitude, coordinates_approximate, categories(name), profile_id, created_at`,
      { count: "exact" },
    )
    .or(
      `post_name.ilike.%${escapedQuery}%,post_description.ilike.%${escapedQuery}%`,
    )
    .eq("is_active", true)
    .eq("is_arranged", false)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (filters?.categoryIds?.length) {
    queryBuilder = queryBuilder.in("category_id", filters.categoryIds);
  }

  const { data: posts, error: fuzzyError, count } = await queryBuilder;

  if (fuzzyError) {
    logger.error("Fuzzy search failed", fuzzyError);
    throw new AppError("Search temporarily unavailable", "SEARCH_ERROR", 503);
  }

  let results = transformPostsToResults(isPostRowArray(posts) ? posts : []);

  if (filters?.location) {
    results = filterByDistance(results, filters.location);
  }

  return { results, total: count || 0 };
}
