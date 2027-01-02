"use client";

import { useTranslations } from "next-intl";

import { cn } from "@/lib/utils";
import { STATUS_COLORS } from "./constants";
import type { CampaignStatusCounts } from "./types";

export function CampaignStatusPills({
  counts,
  statusFilter,
  toggleStatusFilter,
}: {
  counts: CampaignStatusCounts;
  statusFilter: string;
  toggleStatusFilter: (status: string) => void;
}) {
  const t = useTranslations();

  return (
    <div className="flex flex-wrap gap-2">
      <StatusPill
        label={t("draft")}
        count={counts.draft}
        color="slate"
        active={statusFilter === "draft"}
        onClick={() => toggleStatusFilter("draft")}
      />
      <StatusPill
        label={t("scheduled")}
        count={counts.scheduled}
        color="blue"
        active={statusFilter === "scheduled"}
        onClick={() => toggleStatusFilter("scheduled")}
      />
      <StatusPill
        label={t("sending")}
        count={counts.sending}
        color="amber"
        active={statusFilter === "sending"}
        onClick={() => toggleStatusFilter("sending")}
      />
      <StatusPill
        label={t("sent")}
        count={counts.sent}
        color="emerald"
        active={statusFilter === "sent"}
        onClick={() => toggleStatusFilter("sent")}
      />
    </div>
  );
}

function StatusPill({
  label,
  count,
  color,
  active,
  onClick,
}: {
  label: string;
  count: number;
  color: keyof typeof STATUS_COLORS;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "px-3 py-1.5 rounded-full text-xs font-medium transition-colors",
        active ? STATUS_COLORS[color].active : STATUS_COLORS[color].inactive,
      )}
    >
      {label} ({count})
    </button>
  );
}
