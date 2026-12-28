"use client";

import { cn } from "@/lib/utils";
import type { InitialProductStateType } from "@/types/product.types";
import { useTranslations } from "next-intl";

interface FoodSafetySectionProps {
  post: InitialProductStateType;
  formatFoodSafetyDate: (value: string) => string;
  section: string;
}

export function FoodSafetySection({ post, formatFoodSafetyDate, section }: FoodSafetySectionProps) {
  const t = useTranslations();

  return post.prepared_at || post.use_by || post.storage_instructions ? (
    <section id="pd-food-safety" className={cn(section, "scroll-mt-48")} aria-labelledby="pd-food-safety-heading">
      <h2 id="pd-food-safety-heading" className="mb-3 font-display text-xl font-semibold">
        {t("food_safety")}
      </h2>
      <dl className="space-y-2 text-base">
        {post.prepared_at ? (
          <div className="flex gap-2">
            <dt className="shrink-0 text-muted-foreground">{t("prepared_at")}</dt>
            <dd className="font-medium text-foreground">{formatFoodSafetyDate(post.prepared_at)}</dd>
          </div>
        ) : null}
        {post.use_by ? (
          <div className="flex gap-2">
            <dt className="shrink-0 text-muted-foreground">{t("use_by")}</dt>
            <dd className="font-medium text-foreground">{formatFoodSafetyDate(post.use_by)}</dd>
          </div>
        ) : null}
        {post.storage_instructions ? (
          <div className="flex gap-2">
            <dt className="shrink-0 text-muted-foreground">{t("storage_instructions")}</dt>
            <dd className="whitespace-pre-line text-foreground/90 [overflow-wrap:anywhere]">
              {post.storage_instructions}
            </dd>
          </div>
        ) : null}
      </dl>
    </section>
  ) : null;
}
