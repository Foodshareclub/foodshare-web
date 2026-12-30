/** Deterministic and category query building for cover search. */

import type { CoverInput } from "../listing-cover.ts";
import { cleanSearchText, cleanTokens } from "./text.ts";

/**
 * Neutral category query pool per listing category (t_73e299f5).
 *
 * Category-only listings (no usable subject tokens, or the relevance model
 * returned categoryOnly) historically shared one fixed two-query pair per
 * category. The most-recent-200-post exclusion window drained those shared
 * CC-Zero pools after the December burst, so every categoryOnly row failed
 * identically with "No sufficiently relevant licensed cover found"
 * (t_5e3e75a9 diagnosis, decision D). Widening the pool and rotating it
 * across the two license passes lets distinct listings draw from distinct
 * candidate sets. This widens the SEARCH SURFACE only: every candidate still
 * passes the same license, host, neutral-category, supplies and exclusion
 * gates. The historical pair stays first so existing tuned behavior is a
 * prefix of the pool.
 */
export function categoryQueries(postType: string): string[] {
  if (postType === "fridge") {
    return ["community refrigerator", "food pantry", "community fridge"];
  }
  if (
    ["food", "wanted", "foodbank", "vegan", "zerowaste", "volunteer", "organisation"].includes(
      postType,
    )
  ) {
    return [
      "fresh produce",
      "food basket",
      "farm produce",
      "mixed vegetables",
      "grocery",
      "produce section",
    ];
  }
  return ["household items", "community sharing", "donation supplies", "household goods"];
}

export function buildDeterministicQueries(
  input: CoverInput,
): { queries: string[]; categoryOnly: boolean } {
  const titleTokens = cleanTokens(input.title);
  const descTokens = cleanTokens(input.description ?? "");
  const foodCategory = [
    "food",
    "wanted",
    "foodbank",
    "vegan",
    "zerowaste",
    "volunteer",
    "organisation",
  ].includes(input.postType);

  if (titleTokens.length === 0 && descTokens.length === 0) {
    return { queries: categoryQueries(input.postType), categoryOnly: true };
  }

  const queries: string[] = [];
  const cleanTitle = cleanSearchText(input.title)
    .replace(/\s+/g, " ")
    .trim();

  if (cleanTitle.length >= 2) {
    queries.push(cleanTitle);
  }

  const categorySuffix = foodCategory ? "food" : input.postType;
  if (cleanTitle.length >= 2 && titleTokens.length <= 2) {
    queries.push(`${cleanTitle} ${categorySuffix}`);
  }

  const distinctDescTokens = descTokens.filter((dt) => !titleTokens.includes(dt));
  if (titleTokens.length > 0 && distinctDescTokens.length > 0) {
    queries.push(`${titleTokens.slice(0, 2).join(" ")} ${distinctDescTokens[0]}`);
  } else if (distinctDescTokens.length >= 2) {
    queries.push(distinctDescTokens.slice(0, 3).join(" "));
  }

  const seen = new Set<string>();
  const deduplicated: string[] = [];
  for (const q of queries) {
    const key = q.toLowerCase();
    if (q.length >= 2 && !seen.has(key)) {
      seen.add(key);
      deduplicated.push(q);
    }
  }

  return { queries: deduplicated.slice(0, 3), categoryOnly: false };
}
