"use client";

import { Button } from "@/components/ui/button";
import { useTranslations } from "next-intl";

interface FeedErrorAlertProps {
  onRetry: () => void;
}

/**
 * FeedErrorAlert - the "something went wrong" retry banner under the feed.
 * Extracted verbatim from the HomeClient error region (t_d73d3715); the
 * retry branch lives in useHomeClient's handleRetry.
 */
export function FeedErrorAlert({ onRetry }: FeedErrorAlertProps) {
  const t = useTranslations();

  return (
    <div role="alert" className="flex flex-col items-center gap-3 px-4 py-8">
      <p className="text-muted-foreground">{t("something_went_wrong")}</p>
      <Button variant="outline" onClick={onRetry}>
        {t("try_again")}
      </Button>
    </div>
  );
}
