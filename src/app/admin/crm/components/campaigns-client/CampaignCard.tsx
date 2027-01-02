"use client";

import { Copy, Edit, Eye, MoreHorizontal, Trash2 } from "lucide-react";
import { m } from "framer-motion";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Progress } from "@/components/ui/progress";
import type { RecentCampaign } from "@/lib/data/admin-email";
import { cn } from "@/lib/utils";
import { CAMPAIGN_STATUS_CONFIG } from "./constants";

export function CampaignCard({ campaign, onView }: { campaign: RecentCampaign; onView: () => void }) {
  const t = useTranslations();
  const config = CAMPAIGN_STATUS_CONFIG[campaign.status] || CAMPAIGN_STATUS_CONFIG.draft;

  const openRate = campaign.totalSent > 0 ? ((campaign.totalOpened / campaign.totalSent) * 100).toFixed(1) : "0";
  const clickRate = campaign.totalOpened > 0 ? ((campaign.totalClicked / campaign.totalOpened) * 100).toFixed(1) : "0";

  const displayDate = campaign.sentAt
    ? new Date(campaign.sentAt).toLocaleDateString()
    : campaign.scheduledAt
      ? `${t("scheduled")}: ${new Date(campaign.scheduledAt).toLocaleDateString()}`
      : new Date(campaign.createdAt).toLocaleDateString();

  return (
    <m.div
      layout
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      exit={{ opacity: 0, scale: 0.95 }}
      className="group rounded-xl border border-border/50 bg-card/50 hover:bg-card hover:shadow-lg hover:border-border transition-all duration-200"
    >
      <div className="p-4">
        {/* Header */}
        <div className="flex items-start justify-between mb-3">
          <div className="flex-1 min-w-0 pe-2">
            <h3 className="font-semibold text-foreground truncate">{campaign.name}</h3>
            <p className="text-xs text-muted-foreground truncate mt-0.5">{campaign.subject}</p>
          </div>
          <div className="flex items-center gap-1">
            <Badge className={cn("text-xs capitalize gap-1", config.bg, config.text)}>
              {config.icon}
              {campaign.status}
            </Badge>
            <CampaignActions onView={onView} />
          </div>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-3 gap-2 mb-3">
          <MetricBox value={campaign.totalSent.toLocaleString()} label={t("sent")} />
          <MetricBox value={`${openRate}%`} label={t("opened")} valueColor="text-emerald-600" />
          <MetricBox value={`${clickRate}%`} label={t("clicked")} valueColor="text-blue-600" />
        </div>

        {/* Progress (for sending campaigns) */}
        {campaign.status === "sending" && campaign.totalRecipients > 0 && (
          <div className="space-y-1">
            <div className="flex justify-between text-xs text-muted-foreground">
              <span>{t("progress")}</span>
              <span>{Math.round((campaign.totalSent / campaign.totalRecipients) * 100)}%</span>
            </div>
            <Progress value={(campaign.totalSent / campaign.totalRecipients) * 100} className="h-1.5" />
          </div>
        )}

        {/* Footer */}
        <div className="flex items-center justify-between pt-3 border-t border-border/50 mt-3">
          <span className="text-xs text-muted-foreground">{displayDate}</span>
          <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={onView}>
            {t("view")}
          </Button>
        </div>
      </div>
    </m.div>
  );
}

function MetricBox({
  value,
  label,
  valueColor = "text-foreground",
}: {
  value: string;
  label: string;
  valueColor?: string;
}) {
  return (
    <div className="text-center p-2 rounded-lg bg-muted/30">
      <p className={cn("text-lg font-bold", valueColor)}>{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}

function CampaignActions({ onView }: { onView: () => void }) {
  const t = useTranslations();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity">
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={onView}>
          <Eye className="h-4 w-4 me-2" />
          {t("view_details")}
        </DropdownMenuItem>
        <DropdownMenuItem>
          <Edit className="h-4 w-4 me-2" />
          {t("edit")}
        </DropdownMenuItem>
        <DropdownMenuItem>
          <Copy className="h-4 w-4 me-2" />
          {t("duplicate")}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-destructive">
          <Trash2 className="h-4 w-4 me-2" />
          {t("delete")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
