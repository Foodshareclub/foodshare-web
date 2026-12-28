import type { EmailDashboardStats, RecentCampaign } from "@/lib/data/admin-email";

export interface CampaignsClientProps {
  campaigns: RecentCampaign[];
  stats: EmailDashboardStats;
}

export type SortField = "createdAt" | "sentAt" | "name" | "totalSent";

export interface CampaignStatusCounts {
  draft: number;
  scheduled: number;
  sending: number;
  sent: number;
}
