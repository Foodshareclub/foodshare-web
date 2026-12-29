"use client";

import { Skeleton } from "@/components/ui/skeleton";
import dynamic from "next/dynamic";

function AnalyticsLoadingFallback() {
  return (
    <div className="grid gap-6 p-6">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <Skeleton className="h-32 rounded-xl" />
        <Skeleton className="h-32 rounded-xl" />
        <Skeleton className="h-32 rounded-xl" />
        <Skeleton className="h-32 rounded-xl" />
      </div>
      <Skeleton className="h-[400px] rounded-xl" />
    </div>
  );
}

function AIAnalyticsLoadingFallback() {
  return (
    <div className="space-y-4 rounded-lg border bg-card p-6">
      <Skeleton className="h-6 w-48" />
      <Skeleton className="h-10 w-full" />
      <div className="flex gap-2">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-8 w-32" />
      </div>
    </div>
  );
}

// Lazy-load AnalyticsDashboard (includes Recharts ~290KB) - only loads on this route
const AnalyticsDashboard = dynamic(
  () =>
    import("@/app/admin/analytics/components/AnalyticsDashboard").then((m) => ({
      default: m.AnalyticsDashboard,
    })),
  {
    ssr: false,
    loading: AnalyticsLoadingFallback,
  },
);

// Lazy-load AIAnalyticsPanel
const AIAnalyticsPanel = dynamic(
  () =>
    import("@/app/admin/analytics/components/AIAnalyticsPanel").then((m) => ({
      default: m.AIAnalyticsPanel,
    })),
  {
    ssr: false,
    loading: AIAnalyticsLoadingFallback,
  },
);

function ReferralFunnelLoadingFallback() {
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Skeleton className="h-20 rounded-lg" />
        <Skeleton className="h-20 rounded-lg" />
        <Skeleton className="h-20 rounded-lg" />
        <Skeleton className="h-20 rounded-lg" />
      </div>
      <Skeleton className="h-[360px] rounded-xl" />
    </div>
  );
}

function CohortRetentionLoadingFallback() {
  return (
    <div className="space-y-4 rounded-lg border bg-card p-6">
      <Skeleton className="h-6 w-56" />
      <Skeleton className="h-16 w-full" />
    </div>
  );
}

// Lazy-load ReferralFunnelPanel (t_ad9d7d80) — also pulls Recharts, which the
// dashboard already loads; kept dynamic so this section stays a separate chunk.
const ReferralFunnelPanel = dynamic(
  () =>
    import("@/app/admin/analytics/components/ReferralFunnelPanel").then((m) => ({
      default: m.ReferralFunnelPanel,
    })),
  {
    ssr: false,
    loading: ReferralFunnelLoadingFallback,
  },
);

// Lazy-load CohortRetentionPanel (weekly cohort-retention slice, t_58960314)
const CohortRetentionPanel = dynamic(
  () =>
    import("@/app/admin/analytics/components/CohortRetentionPanel").then((m) => ({
      default: m.CohortRetentionPanel,
    })),
  {
    ssr: false,
    loading: CohortRetentionLoadingFallback,
  },
);

export default function AdminAnalyticsPage() {
  return (
    <div className="h-full overflow-y-auto">
      <div className="space-y-6 pb-6">
        <div className="flex items-center justify-between sticky top-0 bg-muted/30 backdrop-blur-sm py-2 -mx-1 px-1 z-10">
          <h1 className="text-3xl font-bold tracking-tight">Analytics</h1>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground bg-muted px-2 py-1 rounded-md">Powered by MotherDuck</span>
          </div>
        </div>
        <AnalyticsDashboard />

        {/* Referral growth funnel (t_ad9d7d80) — in-estate row-level view */}
        <ReferralFunnelPanel />

        {/* Weekly cohort-retention slice (t_58960314) */}
        <CohortRetentionPanel />

        {/* AI-Powered Analytics Section */}
        <div className="rounded-lg border bg-card p-6">
          <AIAnalyticsPanel />
        </div>
      </div>
    </div>
  );
}
