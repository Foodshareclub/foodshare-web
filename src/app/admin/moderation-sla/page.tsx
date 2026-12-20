import {
  getModerationSlaData,
  MODERATION_SLA_DEFAULT_THRESHOLD_HOURS,
  MODERATION_SLA_THRESHOLDS_HOURS,
  roundTo1,
} from "@/lib/data/reports";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

/** Maps post_reports.reason (DB check constraint) to Reports.reasons catalog keys. */
const REASON_CATALOG_KEY: Record<string, string> = {
  spam: "spam",
  inappropriate: "inappropriate",
  misleading: "misleading",
  expired: "expired",
  wrong_location: "wrongLocation",
  safety_concern: "safetyConcern",
  duplicate: "duplicate",
  other: "other",
};

function formatHours(value: number | null): string {
  return value === null ? "—" : roundTo1(value).toFixed(1);
}

export default async function ModerationSlaPage() {
  const t = await getTranslations("ModerationSla");
  const tReasons = await getTranslations("Reports.reasons");
  const data = await getModerationSlaData();

  const stats = [
    { label: t("openReports"), value: String(data.openCount) },
    { label: t("oldestOpen"), value: formatHours(data.oldestOpenHours) },
    { label: t("liveBreaches"), value: String(data.liveBreaches.length) },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">
          {t("subtitle", {
            safety: MODERATION_SLA_THRESHOLDS_HOURS.safety_concern ?? MODERATION_SLA_DEFAULT_THRESHOLD_HOURS,
            others: MODERATION_SLA_DEFAULT_THRESHOLD_HOURS,
          })}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        {stats.map((stat) => (
          <div key={stat.label} className="bg-background rounded-lg border border-border p-6">
            <p className="text-sm text-muted-foreground">{stat.label}</p>
            <p className="text-2xl font-semibold">{stat.value}</p>
          </div>
        ))}
      </div>

      <div className="bg-background rounded-lg border border-border p-6 space-y-4">
        <div>
          <h2 className="text-lg font-semibold">{t("breachTitle")}</h2>
          <p className="text-sm text-muted-foreground">{t("breachHint")}</p>
        </div>
        {data.liveBreaches.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("noBreaches")}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-start">
                <th scope="col" className="py-2 pe-4 font-medium">
                  {t("colReason")}
                </th>
                <th scope="col" className="py-2 pe-4 font-medium">
                  {t("colPost")}
                </th>
                <th scope="col" className="py-2 font-medium">
                  {t("colAge")}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.liveBreaches.map((breach) => (
                <tr key={breach.id} className="border-b border-border/50">
                  <td className="py-2 pe-4">
                    {(() => {
                      const key = REASON_CATALOG_KEY[breach.reason];
                      return key ? tReasons(key) : breach.reason;
                    })()}
                  </td>
                  <td className="py-2 pe-4">
                    <Link href={`/product/${breach.post_id}`} className="underline">
                      #{breach.post_id}
                    </Link>
                  </td>
                  <td className="py-2">{formatHours(breach.elapsed_hours)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="bg-background rounded-lg border border-border p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold">{t("tfrTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("tfrHint")}</p>
          </div>
          <dl className="grid grid-cols-2 gap-4 text-sm">
            <div>
              <dt className="text-muted-foreground">{t("median")}</dt>
              <dd className="text-2xl font-semibold">{formatHours(data.tfrP50Hours)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("p95")}</dt>
              <dd className="text-2xl font-semibold">{formatHours(data.tfrP95Hours)}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("breachRate")}</dt>
              <dd className="text-2xl font-semibold">
                {data.breachRatePct === null ? "—" : `${roundTo1(data.breachRatePct).toFixed(1)}%`}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">{t("resolvedCount")}</dt>
              <dd className="text-2xl font-semibold">{data.resolved30d}</dd>
            </div>
          </dl>
        </div>

        <div className="bg-background rounded-lg border border-border p-6 space-y-4">
          <div>
            <h2 className="text-lg font-semibold">{t("byReason")}</h2>
            <p className="text-sm text-muted-foreground">{t("byReasonHint")}</p>
          </div>
          {data.byReason.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("noResolved")}</p>
          ) : (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-start">
                  <th scope="col" className="py-2 pe-4 font-medium">
                    {t("colReason")}
                  </th>
                  <th scope="col" className="py-2 pe-4 font-medium">
                    {t("colCount")}
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    {t("colBreaches")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.byReason.map((row) => (
                  <tr key={row.reason} className="border-b border-border/50">
                    <td className="py-2 pe-4">
                      {(() => {
                        const key = REASON_CATALOG_KEY[row.reason];
                        return key ? tReasons(key) : row.reason;
                      })()}
                    </td>
                    <td className="py-2 pe-4">{row.count}</td>
                    <td className="py-2">{row.breaches}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
