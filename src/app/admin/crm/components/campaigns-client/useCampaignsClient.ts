"use client";

import { useState } from "react";

import type { RecentCampaign } from "@/lib/data/admin-email";
import type { SortField } from "./types";

/**
 * State for the campaigns screen: search, status/type filters, sort, the
 * selected campaign, and the create dialog. Mirrors the original
 * CampaignsClient state block exactly — hook order and closure identities
 * preserved (toggleStatusFilter/handleSort are recreated per render, same
 * as the monolith's inline handlers).
 */
export function useCampaignsClient(campaigns: RecentCampaign[]) {
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [sortField, setSortField] = useState<SortField>("createdAt");
  const [sortOrder, setSortOrder] = useState<"asc" | "desc">("desc");
  const [selectedCampaign, setSelectedCampaign] = useState<RecentCampaign | null>(null);
  const [showCreateDialog, setShowCreateDialog] = useState(false);

  const filteredCampaigns = campaigns
    .filter((c) => {
      const matchesSearch =
        c.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        c.subject.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesStatus = statusFilter === "all" || c.status === statusFilter;
      const matchesType = typeFilter === "all" || c.campaignType === typeFilter;
      return matchesSearch && matchesStatus && matchesType;
    })
    .sort((a, b) => {
      const aVal = a[sortField] || "";
      const bVal = b[sortField] || "";
      const comparison = String(aVal).localeCompare(String(bVal));
      return sortOrder === "asc" ? comparison : -comparison;
    });

  const draftCount = campaigns.filter((c) => c.status === "draft").length;
  const scheduledCount = campaigns.filter((c) => c.status === "scheduled").length;
  const sentCount = campaigns.filter((c) => c.status === "sent").length;
  const sendingCount = campaigns.filter((c) => c.status === "sending").length;

  const toggleStatusFilter = (status: string) => {
    setStatusFilter(statusFilter === status ? "all" : status);
  };
  const handleSort = (field: SortField, order: "asc" | "desc") => {
    setSortField(field);
    setSortOrder(order);
  };

  return {
    searchQuery,
    setSearchQuery,
    statusFilter,
    typeFilter,
    setTypeFilter,
    handleSort,
    selectedCampaign,
    setSelectedCampaign,
    showCreateDialog,
    setShowCreateDialog,
    filteredCampaigns,
    statusCounts: { draft: draftCount, scheduled: scheduledCount, sending: sendingCount, sent: sentCount },
    toggleStatusFilter,
  };
}
