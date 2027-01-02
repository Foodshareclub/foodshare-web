"use client";

import { Megaphone, Plus } from "lucide-react";
import { AnimatePresence } from "framer-motion";
import { useTranslations } from "next-intl";
import type React from "react";

import { Button } from "@/components/ui/button";
import type { RecentCampaign } from "@/lib/data/admin-email";

import { CampaignCard } from "./CampaignCard";

export function CampaignCardGrid({
  campaigns,
  searchQuery,
  onView,
  onCreate,
}: {
  campaigns: RecentCampaign[];
  searchQuery: string;
  onView: (campaign: RecentCampaign) => void;
  onCreate: () => void;
}) {
  const t = useTranslations();

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      <AnimatePresence mode="popLayout">
        {campaigns.map((campaign) => (
          <CampaignCard key={campaign.id} campaign={campaign} onView={() => onView(campaign)} />
        ))}
      </AnimatePresence>
      {campaigns.length === 0 && (
        <div className="col-span-full">
          <EmptyState
            icon={<Megaphone className="h-12 w-12" />}
            title={t("no_campaigns_found")}
            description={searchQuery ? t("try_different_search") : t("create_first_campaign")}
            action={
              <Button onClick={onCreate} className="gap-2">
                <Plus className="h-4 w-4" />
                {t("create_campaign")}
              </Button>
            }
          />
        </div>
      )}
    </div>
  );
}

function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-12 text-center">
      <div className="text-muted-foreground/50 mb-4">{icon}</div>
      <h3 className="font-semibold text-lg mb-1">{title}</h3>
      <p className="text-sm text-muted-foreground mb-4">{description}</p>
      {action}
    </div>
  );
}
