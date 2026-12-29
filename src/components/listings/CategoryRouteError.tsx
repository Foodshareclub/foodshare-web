"use client";

import { ErrorDisplay, ProductCategoryLinks, ProductErrorSuggestions } from "@/components/error";
import { useTranslations } from "next-intl";

type CategoryErrorKey =
  | "borrow"
  | "foodbank"
  | "fridge"
  | "organisation"
  | "pantries"
  | "things"
  | "vegan"
  | "volunteer"
  | "wanted"
  | "zerowaste";

interface CategoryRouteErrorProps {
  categoryKey: CategoryErrorKey;
  error: Error & { digest?: string };
  reset: () => void;
}

/**
 * Shared category route error boundary with contextual recovery actions.
 */
export function CategoryRouteError({ categoryKey, error, reset }: CategoryRouteErrorProps) {
  const t = useTranslations("categories");

  return (
    <>
      <div className="bg-card border-b border-border">
        <div className="container mx-auto px-4 py-6">
          <h1 className="text-2xl font-bold text-foreground">{t(categoryKey)}</h1>
        </div>
      </div>

      <div className="container mx-auto px-4 py-12">
        <ErrorDisplay error={error} reset={reset} variant="food" footerContent={<ProductErrorSuggestions />} />
        <ProductCategoryLinks />
      </div>
    </>
  );
}
