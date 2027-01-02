"use client";

import { ScrollArea } from "@/components/ui/scroll-area";

import { CampaignCardGrid } from "./campaigns-client/CampaignCardGrid";
import { CampaignDetailDialog } from "./campaigns-client/CampaignDetailDialog";
import { CampaignStatsGrid } from "./campaigns-client/CampaignStatsGrid";
import { CampaignStatusPills } from "./campaigns-client/CampaignStatusPills";
import { CampaignsToolbar } from "./campaigns-client/CampaignsToolbar";
import { CreateCampaignDialog } from "./campaigns-client/CreateCampaignDialog";
import { useCampaignsClient } from "./campaigns-client/useCampaignsClient";
import type { CampaignsClientProps } from "./campaigns-client/types";

/**
 * CampaignsClient - admin email campaigns screen.
 *
 * Container over the flat co-located campaigns-client/ directory: state lives
 * in useCampaignsClient, the stats/pills/toolbar/card-grid regions and the two
 * dialogs are named components. Behavior- and UI-preserving split of the
 * original 679-LOC monolith (t_901a4332).
 */
export function CampaignsClient({ campaigns, stats }: CampaignsClientProps) {
  const {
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
    statusCounts,
    toggleStatusFilter,
  } = useCampaignsClient(campaigns);

  return (
    <div className="flex flex-col h-full min-h-0">
      <ScrollArea className="flex-1">
        <div className="p-5 space-y-5">
          {/* Stats Grid */}
          <CampaignStatsGrid campaignCount={campaigns.length} stats={stats} />

          {/* Status Filter Pills */}
          <CampaignStatusPills
            counts={statusCounts}
            statusFilter={statusFilter}
            toggleStatusFilter={toggleStatusFilter}
          />

          {/* Toolbar */}
          <CampaignsToolbar
            searchQuery={searchQuery}
            onSearchQueryChange={setSearchQuery}
            typeFilter={typeFilter}
            onTypeFilterChange={setTypeFilter}
            onSort={handleSort}
            onCreate={() => setShowCreateDialog(true)}
          />

          {/* Campaign Cards Grid */}
          <CampaignCardGrid
            campaigns={filteredCampaigns}
            searchQuery={searchQuery}
            onView={(campaign) => setSelectedCampaign(campaign)}
            onCreate={() => setShowCreateDialog(true)}
          />
        </div>
      </ScrollArea>

      {/* Dialogs */}
      <CampaignDetailDialog
        campaign={selectedCampaign}
        open={!!selectedCampaign}
        onClose={() => setSelectedCampaign(null)}
      />
      <CreateCampaignDialog open={showCreateDialog} onClose={() => setShowCreateDialog(false)} />
    </div>
  );
}
