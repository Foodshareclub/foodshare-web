"use client";

/**
 * Referral funnel panel (t_b4ba9978).
 *
 * Admin analytics slice for the invite → sign-up → first-claim loop. Data
 * comes from the admin-guarded `fetchReferralFunnel` action; the summary is
 * PII-free (counts, hash-prefix referral codes, variant labels). All display
 * text goes through the catalogue — the i18n ratchet admits no hardcoded
 * strings in new files.
 */

import { fetchReferralFunnel } from "@/app/actions/referral-funnel";
import type { ReferralFunnelSummary } from "@/lib/referral-funnel";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

const MAX_REFERRER_ROWS = 10;

export function ReferralFunnelPanel() {
  const t = useTranslations();
  const [summary, setSummary] = useState<ReferralFunnelSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await fetchReferralFunnel();
      if (cancelled) return;
      if (result.success && result.data) {
        setSummary(result.data);
      } else {
        setFailed(true);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return <p className="text-sm text-muted-foreground">{t("referral_funnel_loading")}</p>;
  }
  if (failed || !summary) {
    return <p className="text-sm text-destructive">{t("referral_funnel_error")}</p>;
  }

  const stepKeys = [
    "referral_funnel_step_invited",
    "referral_funnel_step_signed_up",
    "referral_funnel_step_first_claim",
  ] as const;
  const hasActivity = summary.invitesSent > 0 || summary.signups > 0 || summary.firstClaims > 0;

  return (
    <div className="space-y-4">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("referral_funnel_title")}</h2>
        <span className="text-xs text-muted-foreground">
          {t("referral_funnel_window", { days: summary.windowDays })}
        </span>
      </div>

      {!hasActivity ? (
        <p className="text-sm text-muted-foreground">{t("referral_funnel_empty")}</p>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {summary.steps.map((step, index) => (
              <div key={stepKeys[index]} className="rounded-lg border bg-background p-4">
                <p className="text-xs uppercase tracking-wide text-muted-foreground">{t(stepKeys[index])}</p>
                <p className="mt-1 text-2xl font-bold">{step.count}</p>
                {index > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {t("referral_funnel_dropoff", { pct: Math.round(step.dropoff * 100) })}
                  </p>
                )}
              </div>
            ))}
          </div>

          {summary.byRefCode.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-medium">{t("referral_funnel_top_referrers")}</h3>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-start text-xs uppercase tracking-wide text-muted-foreground">
                    <th className="py-1 pe-4 font-medium">{t("referral_funnel_col_code")}</th>
                    <th className="py-1 pe-4 font-medium">{t("referral_funnel_col_invites")}</th>
                    <th className="py-1 pe-4 font-medium">{t("referral_funnel_col_signups")}</th>
                    <th className="py-1 font-medium">{t("referral_funnel_col_claims")}</th>
                  </tr>
                </thead>
                <tbody>
                  {summary.byRefCode.slice(0, MAX_REFERRER_ROWS).map((slice) => (
                    <tr key={slice.key} className="border-b last:border-0">
                      <td className="py-1 pe-4 font-mono text-xs">{slice.key}</td>
                      <td className="py-1 pe-4">{slice.invites}</td>
                      <td className="py-1 pe-4">{slice.signups}</td>
                      <td className="py-1">{slice.claims}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {summary.byVariant.length > 0 && (
            <div>
              <h3 className="mb-2 text-sm font-medium">{t("referral_funnel_by_variant")}</h3>
              <div className="flex flex-wrap gap-2">
                {summary.byVariant.map((slice) => (
                  <span key={slice.key} className="rounded-md bg-muted px-2 py-1 text-xs">
                    {slice.key}: {slice.invites}/{slice.signups}/{slice.claims}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
