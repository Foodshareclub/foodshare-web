"use client";

import type { InitialProductStateType } from "@/types/product.types";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { useTranslations } from "next-intl";

interface StatusNoticesProps {
  post: InitialProductStateType;
}

export function StatusNotices({ post }: StatusNoticesProps) {
  const t = useTranslations();

  return (
    <>
      {!post.is_active && (
        <p className="mb-6 flex items-center gap-2 rounded-2xl border border-amber-500/20 bg-amber-500/10 p-4 text-sm font-medium text-amber-800 dark:text-amber-300">
          <AlertTriangle className="size-4 shrink-0" aria-hidden="true" />
          <span>{t("this_listing_is_no_longer_active")}</span>
        </p>
      )}
      {post.is_arranged && (
        <p className="mb-6 flex items-center gap-2 rounded-2xl border border-emerald-500/20 bg-emerald-500/10 p-4 text-sm font-medium text-emerald-800 dark:text-emerald-300">
          <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
          <span>{t("this_item_has_been_arranged")}</span>
        </p>
      )}
    </>
  );
}
