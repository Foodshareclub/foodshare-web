export interface ProfileCreatedRow {
  id: string;
  created_time: string | null;
  last_seen_at: string | null;
}

export interface PostCreatedRow {
  created_at: string | null;
  is_active?: boolean | null;
  is_arranged?: boolean | null;
  post_type?: string | null;
  post_views?: number | null;
  post_like_counter?: number | null;
  profile_id?: string | null;
  location_json?: unknown;
  profiles?: { nickname?: string | null } | null;
}

export interface PostEngagementTotals {
  total_views: number | null;
  total_likes: number | null;
  listings_counted: number | null;
}

// ============================================================================
// Types
// ============================================================================

export interface AnalyticsSummary {
  totalUsers: number;
  activeUsers: number;
  activeUsers7d: number;
  totalListings: number;
  activeListings: number;
  arrangedListings: number;
  listingsChange: number;
  usersChange: number;
  activeUsersChange: number;
  arrangedChange: number;
  foodSavedKg: number;
  // Engagement metrics
  totalConversations: number;
  totalViews: number;
  totalLikes: number;
  usersWithPosts: number;
  newUsersThisMonth: number;
  newListingsThisMonth: number;
}

export interface MonthlyGrowth {
  month: string;
  users: number;
  listings: number;
}

export interface DailyActiveUsers {
  date: string;
  count: number;
}

export interface FunnelStep {
  step: string;
  count: number;
  dropoff: number;
}

export interface RetentionCohort {
  cohort: string; // "2024-01"
  size: number;
  month1: number; // Percentage or count returning in month 1
  month2: number;
}

export interface InventoryAge {
  bucket: string;
  count: number;
}

export interface ListingTypeDistribution {
  type: string;
  count: number;
  percentage: number;
}

export interface TopSharer {
  userId: string;
  nickname: string;
  arrangedCount: number;
  totalListings: number;
}

export interface SyncStatus {
  tableName: string;
  lastSyncAt: string | null;
  recordsSynced: number;
  syncMode: string;
}

export interface GeoHotspot {
  latitude: number;
  longitude: number;
  count: number;
  arrangedCount: number;
  postType: string;
}

export interface HourlyActivity {
  hour: number;
  listingCount: number;
  eventCount: number;
}

export interface ReferralFunnelWeek {
  /** Monday-start week bucket, "YYYY-MM-DD". */
  week: string;
  /** share_initiated events. */
  shares: number;
  /** share_completed events. */
  sharesCompleted: number;
  /** DISTINCT users with a referral_landing event (deduped per week). */
  landings: number;
  /** DISTINCT invitees attributed (referral_attributions rows). */
  signups: number;
}

export interface ReferralFunnelCodeRow {
  code: string;
  shares: number;
  landings: number;
  signups: number;
}

export interface ReferralFunnelChannelRow {
  channel: string;
  initiated: number;
  completed: number;
}

export interface ReferralFunnel {
  windowDays: number;
  totals: { shares: number; landings: number; signups: number; codesMinted: number };
  weeks: ReferralFunnelWeek[];
  /** Sorted signups desc, then landings desc, then code asc. */
  codes: ReferralFunnelCodeRow[];
  /** Sorted initiated desc, then completed desc. */
  channels: ReferralFunnelChannelRow[];
}

export interface CohortRetentionState {
  cohortWeek: string;
  signups: number;
  firstClaims: number;
  firstClaimRate: number;
  baselineRate: number;
  baselineWeeks: number;
  minCohort: number;
}
