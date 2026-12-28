"use client";

import { Clock, HeartHandshake, Truck } from "lucide-react";
import { DETAIL_LABELS } from "../listing-detail-helpers";

interface HighlightsStripProps {
  displayHours: string;
  transportationText: string;
}

export function HighlightsStrip({ displayHours, transportationText }: HighlightsStripProps) {
  return (
    <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-3">
      <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Clock className="size-4 text-primary" aria-hidden="true" />
          <span>{DETAIL_LABELS.pickupWindowTitle}</span>
        </div>
        <p className="mt-1.5 text-sm font-semibold text-foreground [text-wrap:pretty]">{displayHours}</p>
      </div>
      <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <HeartHandshake className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          <span>{DETAIL_LABELS.freeShareTitle}</span>
        </div>
        <p className="mt-1.5 text-sm font-semibold text-foreground [text-wrap:pretty]">
          {DETAIL_LABELS.freeShareSubtitle}
        </p>
      </div>
      <div className="rounded-2xl border border-border/70 bg-muted/30 p-3.5">
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
          <Truck className="size-4 text-primary" aria-hidden="true" />
          <span>{DETAIL_LABELS.pickupModeTitle}</span>
        </div>
        <p className="mt-1.5 text-sm font-semibold capitalize text-foreground">
          {transportationText || DETAIL_LABELS.pickupModeFallback}
        </p>
      </div>
    </div>
  );
}
