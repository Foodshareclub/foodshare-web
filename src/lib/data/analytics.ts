/**
 * Analytics Data Layer
 *
 * Cached data fetching functions for analytics.
 * Moved from server actions to follow the architecture rule:
 * Server Actions handle WRITES; data layer handles READS.
 */

export { getAnalyticsSummary } from "./analytics/overview";
export { getDailyActiveUsers, getMonthlyGrowth } from "./analytics/growth";
export { getActivityByHour, getConversionFunnel, getTopSharers, getUserRetentionCohorts } from "./analytics/engagement";
export { getGeographicHotspots, getInventoryAging, getListingTypeDistribution } from "./analytics/listings";
export { getSyncStatus } from "./analytics/sync";
export {
  REFERRAL_FUNNEL_EVENT_TYPES,
  aggregateReferralFunnel,
  getReferralFunnel,
  referralWeekStart,
} from "./analytics/referral-funnel";
export { getCohortRetentionState } from "./analytics/cohort-retention";

export type {
  AnalyticsSummary,
  DailyActiveUsers,
  FunnelStep,
  GeoHotspot,
  HourlyActivity,
  InventoryAge,
  ListingTypeDistribution,
  MonthlyGrowth,
  RetentionCohort,
  SyncStatus,
  TopSharer,
} from "./analytics/types";
export type {
  ReferralFunnel,
  ReferralFunnelChannelRow,
  ReferralFunnelCodeRow,
  ReferralFunnelWeek,
} from "./analytics/types";
export type { CohortRetentionState } from "./analytics/types";
