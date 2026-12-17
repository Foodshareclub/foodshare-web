"use client";

import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";
import Link from "next/link";

interface ListingNotFoundProps {
  homeHref?: string;
}

/**
 * Shared Not Found view for listing detail routes across every category.
 */
export function ListingNotFound({ homeHref = "/food" }: ListingNotFoundProps) {
  const t = useTranslations();

  return (
    <div className="flex min-h-[50vh] flex-col items-center justify-center p-8 text-center">
      <div className="mb-4 text-5xl" aria-hidden="true">
        📭
      </div>
      <h2 className="mb-2 font-display text-2xl font-bold text-foreground [text-wrap:balance]">
        {t("product_not_found")}
      </h2>
      <p className="mb-6 max-w-md text-sm text-muted-foreground sm:text-base [text-wrap:pretty]">
        {t("this_post_may_have_been_removed_or_the_link_is_incorrect")}
      </p>
      <Button asChild variant="brand" size="lg">
        <Link href={homeHref}>{t("browse_products")}</Link>
      </Button>
    </div>
  );
}
