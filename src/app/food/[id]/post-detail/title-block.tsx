"use client";

import { PostTypeBadge } from "@/components/post/PostTypeBadge";
import { ShareButton } from "@/components/share/ShareButton";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { InitialProductStateType } from "@/types/product.types";
import { ArrowDown, Heart, MapPin, Star } from "lucide-react";
import { DETAIL_LABELS, type SafeDisplayCoordinates } from "../listing-detail-helpers";

interface PostDetailTitleBlockProps {
  post: InitialProductStateType;
  isModal: boolean;
  ratingScore: string | null;
  totalReviews: number;
  address: string;
  safeCoords: SafeDisplayCoordinates | null;
  shareUrl: string;
  isSaved: boolean;
  isPendingSave: boolean;
  onToggleSave: () => void;
}

export function PostDetailTitleBlock({
  post,
  isModal,
  ratingScore,
  totalReviews,
  address,
  safeCoords,
  shareUrl,
  isSaved,
  isPendingSave,
  onToggleSave,
}: PostDetailTitleBlockProps) {
  return (
    <header className={cn("flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between", isModal && "px-6 pt-6")}>
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <PostTypeBadge postType={post.post_type} variant="subtle" size="sm" />
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium",
              post.is_arranged
                ? "bg-amber-500/10 text-amber-700 dark:text-amber-300"
                : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
            )}
          >
            <span className={cn("size-1.5 rounded-full", post.is_arranged ? "bg-amber-500" : "bg-emerald-500")} />
            {post.is_arranged ? "Reserved" : "Available"}
          </span>
        </div>
        <h1
          id="detail-heading"
          tabIndex={-1}
          className="font-display text-2xl font-bold tracking-tight text-foreground sm:text-4xl [text-wrap:balance] focus:outline-none"
        >
          {post.post_name}
        </h1>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground">
          <span className="flex items-center gap-1 font-medium text-foreground">
            <Star className="size-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
            <span>{ratingScore ? `${ratingScore} (${totalReviews})` : "New"}</span>
          </span>
          <span aria-hidden="true">·</span>
          <span className="flex min-w-0 items-center gap-1">
            <MapPin className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{address}</span>
          </span>
          {safeCoords && !isModal && (
            <>
              <span aria-hidden="true">·</span>
              <a
                href="#pd-where"
                className="inline-flex items-center gap-1 font-medium text-primary underline-offset-4 transition-colors hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <span>{DETAIL_LABELS.jumpToMap}</span>
                <ArrowDown className="size-3.5" aria-hidden="true" />
              </a>
            </>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <ShareButton
          url={shareUrl}
          title={post.post_name}
          description={post.post_description}
          variant="default"
          targetType="post"
          targetId={String(post.id)}
        />
        <Button
          type="button"
          variant="outline"
          onClick={onToggleSave}
          disabled={isPendingSave}
          aria-pressed={isSaved}
          className="h-10 gap-2 rounded-full px-4 font-medium active:scale-[0.98]"
          aria-label={isSaved ? "Saved to wishlist" : "Save to wishlist"}
        >
          <Heart className={cn(isSaved && "fill-brand text-brand")} aria-hidden="true" />
          <span>{isSaved ? "Saved" : "Save"}</span>
        </Button>
      </div>
    </header>
  );
}
