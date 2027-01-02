"use client";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useRouter } from "next/navigation";

import type { Review } from "./types";

interface RecentReviewsListProps {
  reviews: Review[];
}

export function RecentReviewsList({ reviews }: RecentReviewsListProps) {
  const router = useRouter();

  return (
    <Card className="bg-zinc-900 border-zinc-800">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-white text-base md:text-lg">Recent Reviews</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 md:space-y-3">
        {reviews.length === 0 ? (
          <p className="text-zinc-500 text-sm py-4 text-center">
            No reviews yet. Use the form above to run your first AI review!
          </p>
        ) : (
          reviews.slice(0, 10).map((review) => (
            <button
              type="button"
              key={review.id}
              className="flex w-full items-center justify-between p-2 md:p-3 rounded-lg bg-zinc-800/50 hover:bg-zinc-800 transition-colors cursor-pointer"
              onClick={() => router.push(`/admin/ai-insights/reviews/${review.id}`)}
            >
              <div className="flex items-center gap-2 md:gap-3 min-w-0">
                <div
                  className={`w-2 h-2 rounded-full flex-shrink-0 ${review.result?.line_comments?.[0]?.severity === "critical" ? "bg-red-500" : review.result?.line_comments?.[0]?.severity === "high" ? "bg-orange-500" : "bg-emerald-500"}`}
                />
                <div className="min-w-0">
                  <div className="text-sm font-medium text-white truncate">{review.repo_full_name.split("/")[1]}</div>
                  <div className="text-xs text-zinc-500">
                    PR #{review.pr_number} • {review.result?.line_comments?.length || 0} issues
                  </div>
                </div>
              </div>
              <Badge
                variant="outline"
                className={`flex-shrink-0 text-xs ${review.status === "completed" ? "border-emerald-500 text-emerald-400" : "border-red-500 text-red-400"}`}
              >
                {review.status === "completed" ? "✓" : "✗"}
              </Badge>
            </button>
          ))
        )}
      </CardContent>
    </Card>
  );
}
