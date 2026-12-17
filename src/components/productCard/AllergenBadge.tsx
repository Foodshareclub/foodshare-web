"use client";

import { allergenLabelKey } from "@/lib/allergens";
import { useTranslations } from "next-intl";

/**
 * Allergen badge for listing cards (t_cbde6ef3).
 *
 * The prominent food-safety surface on a card: declared major allergens as
 * filled chips, cross-contact traces ("may contain") as an outlined chip, and
 * the uncertain-ingredients flag. A listing that declares nothing renders
 * nothing — silence is the empty state, not an "allergen-free" claim.
 */
export function AllergenBadge({
  allergens,
  mayContain,
  ingredientsUncertain,
}: {
  allergens?: string[] | null;
  mayContain?: string[] | null;
  ingredientsUncertain?: boolean | null;
}) {
  const t = useTranslations();
  const declared = (allergens ?? []).filter((token) => allergenLabelKey(token));
  const traces = (mayContain ?? []).filter((token) => allergenLabelKey(token));
  if (declared.length === 0 && traces.length === 0 && !ingredientsUncertain) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {declared.map((token) => (
        <span
          key={token}
          className="inline-flex shrink-0 items-center rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900 dark:bg-amber-950 dark:text-amber-200"
        >
          {t(allergenLabelKey(token))}
        </span>
      ))}
      {traces.length > 0 ? (
        <span className="inline-flex shrink-0 items-center rounded-full border border-amber-300 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800 dark:text-amber-300">
          {t("may_contain")}: {traces.map((token) => t(allergenLabelKey(token))).join(", ")}
        </span>
      ) : null}
      {ingredientsUncertain ? (
        <span className="inline-flex shrink-0 items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          {t("ingredients_uncertain")}
        </span>
      ) : null}
    </span>
  );
}
