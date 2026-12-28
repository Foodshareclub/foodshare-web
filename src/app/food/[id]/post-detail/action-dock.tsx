"use client";

import { cn } from "@/lib/utils";
import type { InitialProductStateType } from "@/types/product.types";
import { Clock, MapPin } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { DETAIL_LABELS, type SafeDisplayCoordinates } from "../listing-detail-helpers";

interface ActionDockProps {
  post: InitialProductStateType;
  isModal: boolean;
  displayHours: string;
  address: string;
  safeCoords: SafeDisplayCoordinates | null;
  isExactLocation: boolean;
  primaryAction: ReactNode;
}

export function ActionDock({
  post,
  isModal,
  displayHours,
  address,
  safeCoords,
  isExactLocation,
  primaryAction,
}: ActionDockProps) {
  const t = useTranslations();

  return (
    <aside
      aria-label={t("contact_sharer")}
      data-detail-dock={!isModal ? "" : undefined}
      className={cn(
        "z-40 border-t border-border/80 bg-background/95 p-4 backdrop-blur-lg shadow-[0_-8px_30px_rgba(0,0,0,0.08)] pb-[max(0.875rem,env(safe-area-inset-bottom))]",
        isModal ? "sticky bottom-0 -mx-6 lg:static lg:mx-0" : "fixed inset-x-0 bottom-0 lg:static lg:inset-auto",
        "lg:sticky lg:top-24 lg:rounded-2xl lg:border lg:border-border/80 lg:bg-card/95 lg:p-6 lg:pb-6 lg:shadow-lg lg:backdrop-blur-md",
      )}
    >
      <div className="hidden space-y-3.5 pb-5 lg:block">
        <div className="flex items-center justify-between gap-2">
          <p className="font-display text-xl font-semibold text-foreground">{t("available")}</p>
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
              post.is_arranged
                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
            )}
          >
            <span className={cn("size-1.5 rounded-full", post.is_arranged ? "bg-amber-500" : "bg-emerald-500")} />
            {post.is_arranged ? "Reserved" : "Open"}
          </span>
        </div>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Clock className="size-4 shrink-0 text-primary" aria-hidden="true" />
          <span>{displayHours}</span>
        </p>
        <div className="flex items-start justify-between gap-2 text-sm text-muted-foreground">
          <p className="flex min-w-0 items-center gap-2">
            <MapPin className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span className="truncate">{address}</span>
          </p>
          {safeCoords && !isModal && (
            <a
              href="#pd-where"
              className="shrink-0 text-xs font-medium text-primary underline-offset-4 hover:underline"
            >
              {DETAIL_LABELS.jumpToMap}
            </a>
          )}
        </div>
      </div>
      <div className="flex items-center gap-3">{primaryAction}</div>
      {!isModal && (
        <p className="mt-3.5 hidden text-center text-xs text-muted-foreground lg:block [text-wrap:pretty]">
          {isExactLocation ? DETAIL_LABELS.exactLocationDetail : t("location_approximate_disclaimer")}
        </p>
      )}
    </aside>
  );
}
