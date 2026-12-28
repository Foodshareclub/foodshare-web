"use client";

import { useCallback, useEffect, useState } from "react";

import {
  fetchAnalyticsSummary,
  fetchConversionFunnel,
  fetchDailyActiveUsers,
  fetchInventoryAging,
  fetchListingTypeDistribution,
  fetchMonthlyGrowth,
  fetchTopSharers,
  fetchUserRetentionCohorts,
} from "@/app/actions/analytics-data";
import type {
  AnalyticsSummary,
  DailyActiveUsers,
  FunnelStep,
  InventoryAge,
  ListingTypeDistribution,
  MonthlyGrowth,
  RetentionCohort,
  TopSharer,
} from "@/lib/data/analytics";

/**
 * Data-fetching state for the analytics dashboard: one parallel fetch of all
 * eight datasets on mount, plus the manual `fetchData` refresh the sync badge
 * triggers. Returns the raw datasets and the derived impact metrics.
 */
export function useAnalyticsDashboard() {
  const [summary, setSummary] = useState<AnalyticsSummary | null>(null);
  const [growthData, setGrowthData] = useState<MonthlyGrowth[]>([]);
  const [dauData, setDauData] = useState<DailyActiveUsers[]>([]);
  const [funnelData, setFunnelData] = useState<FunnelStep[]>([]);
  const [cohortData, setCohortData] = useState<RetentionCohort[]>([]);
  const [ageData, setAgeData] = useState<InventoryAge[]>([]);
  const [typeDistribution, setTypeDistribution] = useState<ListingTypeDistribution[]>([]);
  const [topSharers, setTopSharers] = useState<TopSharer[]>([]);
  const [loading, setLoading] = useState(true);
  const [lastSyncAt, setLastSyncAt] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const results = await Promise.all([
        fetchAnalyticsSummary(),
        fetchMonthlyGrowth(),
        fetchDailyActiveUsers(),
        fetchConversionFunnel(),
        fetchUserRetentionCohorts(),
        fetchInventoryAging(),
        fetchListingTypeDistribution(),
        fetchTopSharers(5),
      ]);

      if (results[0].success && results[0].data) setSummary(results[0].data);
      if (results[1].success && results[1].data) setGrowthData(results[1].data);
      if (results[2].success && results[2].data) setDauData(results[2].data);
      if (results[3].success && results[3].data) setFunnelData(results[3].data);
      if (results[4].success && results[4].data) setCohortData(results[4].data);
      if (results[5].success && results[5].data) setAgeData(results[5].data);
      if (results[6].success && results[6].data) setTypeDistribution(results[6].data);
      if (results[7].success && results[7].data) setTopSharers(results[7].data);

      setLastSyncAt(new Date().toISOString());
    } catch (err) {
      console.error("Failed to load analytics", err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setTimeout(() => {
      fetchData();
    }, 0);
  }, [fetchData]);

  const foodSavedKg = summary?.foodSavedKg || 0;
  const co2Prevented = Math.round(foodSavedKg * 2.5);
  const mealsShared = Math.round(foodSavedKg / 0.4);
  const arrangedCount = funnelData.find((s) => s.step === "Arranged")?.count || 0;

  return {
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
  };
}
