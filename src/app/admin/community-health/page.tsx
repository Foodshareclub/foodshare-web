import {
  DEFAULT_WEEKS_BACK,
  WEEKS_BACK_OPTIONS,
  buildCommunityHealthViewModel,
  getCommunityHealthWeekly,
  getLatestTransparencySnapshot,
  getTransparencyReportCurrentQuarter,
} from "@/lib/data/trust-safety";
import { Skeleton } from "@/components/ui/skeleton";
import Link from "next/link";
import dynamic from "next/dynamic";
import { Suspense } from "react";

// Lazy-load CommunityHealthDashboard (includes Recharts ~290KB) — only loads
// on this route. Same lazy pattern as the analytics page; server-page variant
// per the crm/email-automation precedent (no ssr:false needed here).
const CommunityHealthDashboard = dynamic(() =>
  import("@/app/admin/community-health/components/CommunityHealthDashboard").then((m) => m.CommunityHealthDashboard),
);

interface PageProps {
  searchParams: Promise<{ weeks?: string }>;
}

const KPI_SKELETON_KEYS = ["a", "b", "c", "d", "e"] as const;
const CHART_SKELETON_KEYS = ["a", "b", "c", "d"] as const;

function CommunityHealthSkeleton() {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
        {KPI_SKELETON_KEYS.map((k) => (
          <Skeleton key={k} className="h-24 rounded-xl" />
        ))}
      </div>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {CHART_SKELETON_KEYS.map((k) => (
          <Skeleton key={k} className="h-80 rounded-lg" />
        ))}
      </div>
    </div>
  );
}

async function CommunityHealthContent({ weeks }: { weeks: number }) {
  const [weekly, snapshot, qtd] = await Promise.all([
    getCommunityHealthWeekly(weeks),
    getLatestTransparencySnapshot(),
    getTransparencyReportCurrentQuarter(),
  ]);
  const viewModel = buildCommunityHealthViewModel({
    weekly,
    snapshot,
    qtd,
    nowMs: Date.now(),
  });
  return <CommunityHealthDashboard viewModel={viewModel} />;
}

export default async function AdminCommunityHealthPage({ searchParams }: PageProps) {
  const params = await searchParams;
  const weeksRaw = Number.parseInt(params.weeks ?? "", 10);
  const weeks = (WEEKS_BACK_OPTIONS as readonly number[]).includes(weeksRaw) ? weeksRaw : DEFAULT_WEEKS_BACK;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Community health</h1>
          <p className="text-muted-foreground mt-1">
            Trust &amp; safety snapshot trends — weekly-frozen aggregates (pg_cron 45 4 * * 1), service_role reads only.
            NULL renders as — (an empty denominator is not zero); weeks recorded before schema_version 2 show coverage
            gaps, never recomputed values. No region filter: enforcement records carry no region column.
          </p>
        </div>
        <div className="flex gap-1" role="group" aria-label="Weeks back">
          {WEEKS_BACK_OPTIONS.map((option) => (
            <Link
              key={option}
              href={`/admin/community-health?weeks=${option}`}
              className={
                option === weeks
                  ? "px-3 py-1.5 rounded-lg text-sm font-medium bg-foreground text-background"
                  : "px-3 py-1.5 rounded-lg text-sm font-medium bg-muted text-muted-foreground hover:text-foreground"
              }
            >
              {option}w
            </Link>
          ))}
        </div>
      </div>

      <Suspense fallback={<CommunityHealthSkeleton />}>
        <CommunityHealthContent weeks={weeks} />
      </Suspense>
    </div>
  );
}
