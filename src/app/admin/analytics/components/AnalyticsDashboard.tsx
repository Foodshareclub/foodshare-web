"use client";

import { FeatureErrorBoundary } from "@/components/ErrorBoundary";
import { SyncStatusBadge } from "./SyncStatusBadge";

import { DashboardSkeleton } from "./analytics-dashboard/DashboardSkeleton";
import { FunnelChart } from "./analytics-dashboard/FunnelChart";
import { GeoHeatMapCard } from "./analytics-dashboard/GeoHeatMapCard";
import { GrowthCharts } from "./analytics-dashboard/GrowthCharts";
import { ImpactBanner } from "./analytics-dashboard/ImpactBanner";
import { EngagementMetricsRow, KeyMetricsRow } from "./analytics-dashboard/MetricsRows";
import { ListingsDistributionCharts } from "./analytics-dashboard/ListingsDistributionCharts";
import { RetentionCohorts } from "./analytics-dashboard/RetentionCohorts";
import { SharersAndAging } from "./analytics-dashboard/SharersAndAging";
import { useAnalyticsDashboard } from "./analytics-dashboard/useAnalyticsDashboard";

export function AnalyticsDashboard() {
  const {
    summary,
    growthData,
    dauData,
    funnelData,
    cohortData,
    ageData,
    typeDistribution,
    topSharers,
    loading,
    lastSyncAt,
    fetchData,
    foodSavedKg,
    co2Prevented,
    mealsShared,
    arrangedCount,
  } = useAnalyticsDashboard();

  if (loading) {
    return <DashboardSkeleton />;
  }

  return (
    <FeatureErrorBoundary featureName="Analytics Dashboard">
      <div className="space-y-8 animate-in fade-in duration-500">
        {/* Header with Sync Status */}
        <div className="flex items-center justify-between">
          <p className="text-sm text-muted-foreground">Real-time insights from your community</p>
          <SyncStatusBadge lastSyncAt={lastSyncAt} onSyncComplete={fetchData} />
        </div>

        {/* Impact Banner */}
        <ImpactBanner
          foodSavedKg={foodSavedKg}
          co2Prevented={co2Prevented}
          mealsShared={mealsShared}
          successfulShares={arrangedCount}
        />

        {/* Key Metrics - Row 1 */}
        <KeyMetricsRow summary={summary} />

        {/* Engagement Metrics - Row 2 */}
        <EngagementMetricsRow summary={summary} />

        {/* Conversion Funnel */}
        <FunnelChart funnelData={funnelData} />

        {/* Geographic Heat Map */}
        <GeoHeatMapCard />

        {/* Growth Charts Row */}
        <GrowthCharts growthData={growthData} dauData={dauData} />

        {/* Listings & Distribution Row */}
        <ListingsDistributionCharts growthData={growthData} typeDistribution={typeDistribution} />

        {/* Top Sharers & Inventory Age */}
        <SharersAndAging topSharers={topSharers} ageData={ageData} />

        {/* Retention Cohorts */}
        <RetentionCohorts cohortData={cohortData} />
      </div>
    </FeatureErrorBoundary>
  );
}
