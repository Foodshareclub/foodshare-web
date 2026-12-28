"use client";

import { MailOpen, Megaphone, MousePointerClick, Send } from "lucide-react";
import { useTranslations } from "next-intl";
import type React from "react";

import type { EmailDashboardStats } from "@/lib/data/admin-email";
import { cn } from "@/lib/utils";
import { STAT_COLORS } from "./constants";

export function CampaignStatsGrid({ campaignCount, stats }: { campaignCount: number; stats: EmailDashboardStats }) {
  const t = useTranslations();

  return (
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <StatCard
        label={t("total_campaigns")}
        value={campaignCount.toString()}
        icon={<Megaphone className="h-4 w-4" />}
        color="blue"
      />
      <StatCard
        label={t("emails_sent_30d")}
        value={stats.emailsSent30d.toLocaleString()}
        icon={<Send className="h-4 w-4" />}
        color="emerald"
      />
      <StatCard
        label={t("avg_open_rate")}
        value={`${stats.avgOpenRate}%`}
        icon={<MailOpen className="h-4 w-4" />}
        color="violet"
      />
      <StatCard
        label={t("avg_click_rate")}
        value={`${stats.avgClickRate}%`}
        icon={<MousePointerClick className="h-4 w-4" />}
        color="amber"
      />
    </div>
  );
}

function StatCard({
  label,
  value,
  icon,
  color,
}: {
  label: string;
  value: string;
  icon: React.ReactNode;
  color: keyof typeof STAT_COLORS;
}) {
  return (
    <div className="p-4 rounded-xl border border-border/50 bg-card/50">
      <div className="flex items-center gap-3">
        <div className={cn("p-2 rounded-lg", STAT_COLORS[color])}>{icon}</div>
        <div>
          <p className="text-2xl font-bold">{value}</p>
          <p className="text-xs text-muted-foreground">{label}</p>
        </div>
      </div>
    </div>
  );
}
