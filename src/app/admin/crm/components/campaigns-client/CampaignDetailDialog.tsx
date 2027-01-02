"use client";

import { Edit, Megaphone, Users } from "lucide-react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { RecentCampaign } from "@/lib/data/admin-email";
import { cn } from "@/lib/utils";

export function CampaignDetailDialog({
  campaign,
  open,
  onClose,
}: {
  campaign: RecentCampaign | null;
  open: boolean;
  onClose: () => void;
}) {
  const t = useTranslations();

  if (!campaign) return null;

  const openRate = campaign.totalSent > 0 ? ((campaign.totalOpened / campaign.totalSent) * 100).toFixed(1) : "0";
  const clickRate = campaign.totalOpened > 0 ? ((campaign.totalClicked / campaign.totalOpened) * 100).toFixed(1) : "0";

  return (
    <Dialog open={open} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Megaphone className="h-5 w-5 text-primary" />
            {campaign.name}
          </DialogTitle>
        </DialogHeader>
        <Tabs defaultValue="overview" className="mt-4">
          <TabsList className="grid w-full grid-cols-3">
            <TabsTrigger value="overview">{t("overview")}</TabsTrigger>
            <TabsTrigger value="performance">{t("performance")}</TabsTrigger>
            <TabsTrigger value="recipients">{t("recipients")}</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="mt-4">
            <div className="grid grid-cols-2 gap-4">
              <DetailField label={t("subject")} value={campaign.subject} />
              <DetailField label={t("type")} value={campaign.campaignType} capitalize />
              <DetailField label={t("status")} value={campaign.status} badge />
              <DetailField label={t("created")} value={new Date(campaign.createdAt).toLocaleDateString()} />
            </div>
          </TabsContent>

          <TabsContent value="performance" className="mt-4">
            <div className="grid grid-cols-4 gap-3">
              <PerformanceMetric value={campaign.totalRecipients.toLocaleString()} label={t("recipients")} />
              <PerformanceMetric value={campaign.totalSent.toLocaleString()} label={t("sent")} />
              <PerformanceMetric value={`${openRate}%`} label={t("open_rate")} highlight="emerald" />
              <PerformanceMetric value={`${clickRate}%`} label={t("click_rate")} highlight="blue" />
            </div>
          </TabsContent>

          <TabsContent value="recipients" className="mt-4">
            <div className="text-center py-8 text-muted-foreground">
              <Users className="h-12 w-12 mx-auto mb-2 opacity-50" />
              <p>{t("recipients_list_placeholder")}</p>
            </div>
          </TabsContent>
        </Tabs>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("close")}
          </Button>
          <Button>
            <Edit className="h-4 w-4 me-2" />
            {t("edit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DetailField({
  label,
  value,
  capitalize = false,
  badge = false,
}: {
  label: string;
  value: string;
  capitalize?: boolean;
  badge?: boolean;
}) {
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted-foreground">{label}</p>
      {badge ? (
        <Badge variant="secondary" className="capitalize">
          {value}
        </Badge>
      ) : (
        <p className={cn("text-sm font-medium", capitalize && "capitalize")}>{value}</p>
      )}
    </div>
  );
}

function PerformanceMetric({
  value,
  label,
  highlight,
}: {
  value: string;
  label: string;
  highlight?: "emerald" | "blue";
}) {
  const bgClass = highlight ? (highlight === "emerald" ? "bg-emerald-500/20" : "bg-blue-500/20") : "bg-muted/50";
  const textClass = highlight ? (highlight === "emerald" ? "text-emerald-600" : "text-blue-600") : "text-foreground";

  return (
    <div className={cn("p-3 rounded-lg text-center", bgClass)}>
      <p className={cn("text-2xl font-bold", textClass)}>{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
