"use client";

import { ArrowUpDown, Plus, Search } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

import type { SortField } from "./types";

export function CampaignsToolbar({
  searchQuery,
  onSearchQueryChange,
  typeFilter,
  onTypeFilterChange,
  onSort,
  onCreate,
}: {
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  typeFilter: string;
  onTypeFilterChange: (value: string) => void;
  onSort: (field: SortField, order: "asc" | "desc") => void;
  onCreate: () => void;
}) {
  const t = useTranslations();

  return (
    <div className="flex flex-col sm:flex-row gap-3">
      <div className="relative flex-1 max-w-md">
        <Search className="absolute start-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
        <Input
          placeholder={t("search_campaigns")}
          value={searchQuery}
          onChange={(e) => onSearchQueryChange(e.target.value)}
          className="ps-9 h-9 bg-background/50"
        />
      </div>
      <div className="flex gap-2">
        <Select value={typeFilter} onValueChange={onTypeFilterChange}>
          <SelectTrigger className="w-36 h-9 bg-background/50">
            <SelectValue placeholder={t("type")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t("all_types")}</SelectItem>
            <SelectItem value="newsletter">{t("newsletter")}</SelectItem>
            <SelectItem value="announcement">{t("announcement")}</SelectItem>
            <SelectItem value="promotional">{t("promotional")}</SelectItem>
          </SelectContent>
        </Select>
        <SortDropdown onSort={onSort} />
        <Button className="h-9 gap-2" onClick={onCreate}>
          <Plus className="h-4 w-4" />
          {t("new_campaign")}
        </Button>
      </div>
    </div>
  );
}

function SortDropdown({ onSort }: { onSort: (field: SortField, order: "asc" | "desc") => void }) {
  const t = useTranslations();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-9 gap-2">
          <ArrowUpDown className="h-4 w-4" />
          {t("sort")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onClick={() => onSort("createdAt", "desc")}>{t("newest_first")}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onSort("createdAt", "asc")}>{t("oldest_first")}</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => onSort("name", "asc")}>{t("name_a_z")}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => onSort("totalSent", "desc")}>{t("most_sent")}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
