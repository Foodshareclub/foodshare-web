"use client";

/**
 * DonorImpactCard — the donor's own impact summary on /my-posts (t_9af474d6).
 *
 * Fetches `api-v1-donor-impact` (self-scoped; the backend counts the caller's
 * arranged shares and applies the canonical per-item convention) and renders
 * the totals with the methodology caveats and the explicit not-a-medical-claim
 * label required by the card's acceptance criteria. On any failure the card
 * renders nothing — an absent summary beats a wrong one.
 *
 * All user-facing copy comes from the `DonorImpact` catalog namespace; the
 * numbers come from the server response, never recomputed client-side.
 */

import { fetchDonorImpact, type DonorImpactResponse } from "@/lib/api/donor-impact";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";

export function DonorImpactCard() {
  const t = useTranslations("DonorImpact");
  const locale = useLocale();
  const [impact, setImpact] = useState<DonorImpactResponse | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchDonorImpact().then((result) => {
      if (cancelled) return;
      if (result) {
        setImpact(result);
      } else {
        setFailed(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Absent beats wrong: no card while loading, on failure, or with no data.
  if (failed || !impact) return null;

  const fmt = new Intl.NumberFormat(locale);
  const stats = [
    { label: t("meals_label"), value: impact.totals.mealsRescued },
    { label: t("co2_label"), value: impact.totals.co2eKg },
    { label: t("food_label"), value: impact.totals.foodSavedKg },
  ];

  return (
    <section
      className="glass rounded-xl p-6 mb-8"
      aria-label={t("title")}
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 mb-4">
        <h2 className="text-lg font-semibold text-foreground">{t("title")}</h2>
        <span className="text-xs text-muted-foreground">
          {t("shares_label")}: {fmt.format(impact.totals.sharesArranged)}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-4">
        {stats.map((stat) => (
          <div key={stat.label} className="rounded-lg bg-background/60 p-4 text-center">
            <div className="text-3xl font-bold text-emerald-600 dark:text-emerald-400">
              {fmt.format(stat.value)}
            </div>
            <div className="text-sm text-muted-foreground mt-1">{stat.label}</div>
          </div>
        ))}
      </div>

      <p className="text-sm text-muted-foreground mb-2">{t("caveat")}</p>
      <p className="text-xs text-muted-foreground mb-3">{t("methodology")}</p>
      <p className="text-xs font-medium text-muted-foreground border-t border-border pt-3">
        {t("disclaimer")}
      </p>
    </section>
  );
}