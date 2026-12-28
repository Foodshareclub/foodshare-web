"use client";

import { Activity, Award, Heart, ShoppingBag, Users } from "lucide-react";

import type { AnalyticsSummary } from "@/lib/data/analytics";

import { InsightCard } from "../InsightCard";

export function KeyMetricsRow({ summary }: { summary: AnalyticsSummary | null }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
      <InsightCard
        title="Total Users"
        value={summary?.totalUsers || 0}
        change={summary?.usersChange}
        icon={Users}
        iconColor="text-primary"
        iconBgColor="bg-primary/10"
        subtitle={`${summary?.newUsersThisMonth || 0} new this month`}
        delay={0}
      />
      <InsightCard
        title="Active Users"
        value={summary?.activeUsers || 0}
        change={summary?.activeUsersChange}
        icon={Activity}
        iconColor="text-blue-500"
        iconBgColor="bg-blue-500/10"
        subtitle={`${summary?.activeUsers7d || 0} in last 7 days`}
        delay={1}
      />
      <InsightCard
        title="Total Listings"
        value={summary?.totalListings || 0}
        change={summary?.listingsChange}
        icon={ShoppingBag}
        iconColor="text-orange-500"
        iconBgColor="bg-orange-500/10"
        subtitle={`${summary?.activeListings || 0} active`}
        delay={2}
      />
      <InsightCard
        title="Food Saved"
        value={`${summary?.arrangedListings || 0} items`}
        change={summary?.arrangedChange}
        icon={Heart}
        iconColor="text-emerald-500"
        iconBgColor="bg-emerald-500/10"
        subtitle="Successfully arranged"
        delay={3}
      />
    </div>
  );
}

export function EngagementMetricsRow({ summary }: { summary: AnalyticsSummary | null }) {
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
      <InsightCard
        title="Conversations"
        value={summary?.totalConversations || 0}
        icon={Users}
        iconColor="text-purple-500"
        iconBgColor="bg-purple-500/10"
        subtitle="Total chat rooms"
        delay={4}
      />
      <InsightCard
        title="Total Views"
        value={summary?.totalViews || 0}
        icon={Activity}
        iconColor="text-cyan-500"
        iconBgColor="bg-cyan-500/10"
        subtitle="Listing impressions"
        delay={5}
      />
      <InsightCard
        title="Total Likes"
        value={summary?.totalLikes || 0}
        icon={Heart}
        iconColor="text-pink-500"
        iconBgColor="bg-pink-500/10"
        subtitle="Community engagement"
        delay={6}
      />
      <InsightCard
        title="Active Sharers"
        value={summary?.usersWithPosts || 0}
        icon={Award}
        iconColor="text-amber-500"
        iconBgColor="bg-amber-500/10"
        subtitle="Users with listings"
        delay={7}
      />
    </div>
  );
}
