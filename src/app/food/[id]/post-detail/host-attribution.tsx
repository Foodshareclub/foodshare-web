"use client";

import { Badge } from "@/components/ui/badge";
import { formatListingAuthorLabel } from "@/lib/data/author-display";
import type { InitialProductStateType } from "@/types/product.types";
import { Building2, User } from "lucide-react";
import { DETAIL_LABELS } from "../listing-detail-helpers";

interface HostAttributionProps {
  post: InitialProductStateType;
  isOrg: boolean;
  metadata: Record<string, unknown> | undefined;
  // `metadata?.point_person_name` is unknown-typed; the body only Boolean-tests
  // and String()-interpolates it, mirroring the original inline expression.
  pointPerson: unknown;
}

export function HostAttribution({ post, isOrg, metadata, pointPerson }: HostAttributionProps) {
  return (
    <div className="flex items-center justify-between gap-4 pb-6">
      <div className="flex min-w-0 items-center gap-4">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-full bg-muted ring-1 ring-border/60 text-foreground">
          {isOrg ? <Building2 className="size-6" aria-hidden="true" /> : <User className="size-6" aria-hidden="true" />}
        </div>
        <div className="min-w-0">
          <p className="text-xs font-medium text-muted-foreground">
            {post.post_type === "foodbank" ? "Food Bank Entity" : "Hosted by"}
          </p>
          <p className="truncate text-base font-semibold text-foreground">
            {isOrg
              ? post.host_entity ||
                (metadata?.host_company as string | undefined) ||
                (post.post_type === "foodbank" || post.post_type === "pantry" ? post.post_name : "Community Host")
              : formatListingAuthorLabel(post.post_type, post.author_name)}
          </p>
          {Boolean(pointPerson) && (
            <p className="truncate text-sm text-muted-foreground">{`Contact: ${String(pointPerson)}`}</p>
          )}
        </div>
      </div>
      <Badge variant="outline" className="hidden shrink-0 rounded-full text-xs font-medium sm:inline-flex">
        {isOrg ? DETAIL_LABELS.communityOrgBadge : DETAIL_LABELS.communitySharerBadge}
      </Badge>
    </div>
  );
}
