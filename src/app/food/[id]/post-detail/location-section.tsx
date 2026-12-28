"use client";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ReactNode } from "react";
import { AlertTriangle, Compass, MapPin, Navigation, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { DETAIL_LABELS, type SafeDisplayCoordinates } from "../listing-detail-helpers";

interface LocationSectionProps {
  isExactLocation: boolean;
  address: string;
  safeCoords: SafeDisplayCoordinates | null;
  neighborhoodMapHref: string;
  directionsHref: string | null;
  locationSlot?: ReactNode;
  section: string;
}

export function LocationSection({
  isExactLocation,
  address,
  safeCoords,
  neighborhoodMapHref,
  directionsHref,
  locationSlot,
  section,
}: LocationSectionProps) {
  const t = useTranslations();

  return (
    <section id="pd-where" className={cn(section, "scroll-mt-48")} aria-labelledby="pd-where-heading">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 id="pd-where-heading" className="font-display text-xl font-semibold">
              {t("address")}
            </h2>
            {isExactLocation ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
                <ShieldCheck className="size-3.5" aria-hidden="true" />
                {DETAIL_LABELS.exactLocationBadge}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/10 px-2.5 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                <AlertTriangle className="size-3.5" aria-hidden="true" />
                {DETAIL_LABELS.approxZoneBadge}
              </span>
            )}
          </div>
          <p className="mt-2 flex items-center gap-2 text-base font-medium text-foreground">
            <MapPin className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span>{address}</span>
          </p>
          <p className="mt-1.5 text-sm text-muted-foreground [text-wrap:pretty]">
            {isExactLocation ? DETAIL_LABELS.exactLocationDetail : t("location_approximate_disclaimer")}
          </p>
        </div>

        {safeCoords && (
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="outline" size="sm" className="h-9 rounded-full px-3.5">
              <Link href={neighborhoodMapHref}>
                <Compass className="size-3.5" aria-hidden="true" />
                <span>{DETAIL_LABELS.openFullMap}</span>
              </Link>
            </Button>
            {directionsHref && (
              <Button asChild variant="default" size="sm" className="h-9 rounded-full px-3.5">
                <a href={directionsHref} target="_blank" rel="noopener noreferrer">
                  <Navigation className="size-3.5" aria-hidden="true" />
                  <span>{DETAIL_LABELS.getDirections}</span>
                </a>
              </Button>
            )}
          </div>
        )}
      </div>

      {safeCoords && locationSlot ? (
        <div className="mt-5 h-[340px] overflow-hidden rounded-3xl border border-border/80 bg-muted shadow-md ring-1 ring-border/40 sm:h-[400px] lg:h-[440px]">
          {locationSlot}
        </div>
      ) : safeCoords ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/80 bg-muted/40 p-4">
          <div className="min-w-0">
            <p className="text-sm font-medium text-foreground">{address}</p>
            <p className="text-xs text-muted-foreground">{`${safeCoords.lat.toFixed(4)}, ${safeCoords.lng.toFixed(4)}`}</p>
          </div>
          <Button asChild variant="outline" size="sm" className="shrink-0 rounded-full">
            <Link href={neighborhoodMapHref}>
              <MapPin className="size-3.5" aria-hidden="true" />
              {t("Home.nav_map")}
            </Link>
          </Button>
        </div>
      ) : (
        <div className="mt-4 flex items-center gap-3 rounded-2xl border border-dashed border-border bg-muted/30 p-5 text-sm">
          <MapPin className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div>
            <p className="font-medium text-foreground">{DETAIL_LABELS.mapEmptyTitle}</p>
            <p className="text-muted-foreground">{DETAIL_LABELS.mapEmptyDescription}</p>
          </div>
        </div>
      )}
    </section>
  );
}
