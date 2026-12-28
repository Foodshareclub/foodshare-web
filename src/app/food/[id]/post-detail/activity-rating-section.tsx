"use client";

import { cn } from "@/lib/utils";
import type { InitialProductStateType } from "@/types/product.types";
import { Star } from "lucide-react";
import { useTranslations } from "next-intl";

const STAR_VALUES = [1, 2, 3, 4, 5] as const;

interface ActivityRatingSectionProps {
  post: InitialProductStateType;
  likeCount: number;
  isOwner: boolean;
  rating: number;
  onStarClick: (index: number) => void;
  section: string;
}

export function ActivityRatingSection({
  post,
  likeCount,
  isOwner,
  rating,
  onStarClick,
  section,
}: ActivityRatingSectionProps) {
  const t = useTranslations();

  return (
    <section className={cn(section, "space-y-6")}>
      <ul className="flex flex-wrap gap-x-8 gap-y-2 text-sm text-muted-foreground">
        <li>
          <span className="font-semibold text-foreground">{likeCount}</span> likes
        </li>
        <li>
          <span className="font-semibold text-foreground">{post.post_views || 0}</span> views
        </li>
        <li>
          {t("posted")}{" "}
          <span className="font-semibold text-foreground">
            {new Date(post.created_at).toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
            })}
          </span>
        </li>
      </ul>
      {!isOwner && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span id="pd-rate" className="text-sm font-medium text-foreground">
            Rate this listing:
          </span>
          <div className="flex items-center" role="group" aria-labelledby="pd-rate">
            {STAR_VALUES.map((star) => (
              <button
                key={star}
                type="button"
                onClick={() => onStarClick(star - 1)}
                aria-pressed={star <= rating}
                className="flex size-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                aria-label={`Rate ${star} stars`}
              >
                <Star
                  className={cn(
                    "size-5 transition-colors",
                    star <= rating ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40",
                  )}
                />
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
