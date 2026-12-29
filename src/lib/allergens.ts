/**
 * The nine major allergens (t_cbde6ef3). Closed vocabulary — the database
 * `posts_allergens_check` / `posts_may_contain_check` constraints and the
 * edge-function zod schemas enforce the same set, so an unknown token can
 * never reach storage through any write path.
 *
 * Labels resolve through the flat i18n keys `allergen_<token>` (all 21 locales).
 */
export const ALLERGEN_TOKENS = [
  "milk",
  "egg",
  "fish",
  "shellfish",
  "treenut",
  "wheat",
  "peanut",
  "soy",
  "sesame",
] as const;

export type AllergenToken = (typeof ALLERGEN_TOKENS)[number];

/** i18n key for an allergen chip label; unknown tokens render nothing. */
export function allergenLabelKey(token: string): string {
  return (ALLERGEN_TOKENS as readonly string[]).includes(token) ? `allergen_${token}` : "";
}
