"use client";

import { Card, CardContent } from "@/components/ui/card";

import type { RepoConfig, Review } from "./types";

interface ReviewStatsProps {
  reviews: Review[];
  repos: RepoConfig[];
}

export function ReviewStats({ reviews, repos }: ReviewStatsProps) {
  const totalIssues = reviews.reduce((acc, r) => acc + (r.result?.line_comments?.length || 0), 0);
  const criticalIssues = reviews.reduce(
    (acc, r) =>
      acc +
      (r.result?.line_comments?.filter((c: { severity?: string }) => c.severity === "critical" || c.severity === "high")
        .length || 0),
    0,
  );

  return (
    <div className="grid grid-cols-2 md:grid-cols-5 gap-3 md:gap-4">
      <Card className="bg-zinc-900 border-zinc-800">
        <CardContent className="pt-4 md:pt-6 text-center">
          <div className="text-2xl md:text-3xl font-bold text-white">{reviews.length}</div>
          <div className="text-xs md:text-sm text-zinc-500">Reviews</div>
        </CardContent>
      </Card>
      <Card className="bg-zinc-900 border-zinc-800">
        <CardContent className="pt-4 md:pt-6 text-center">
          <div className="text-2xl md:text-3xl font-bold text-yellow-400">{totalIssues}</div>
          <div className="text-xs md:text-sm text-zinc-500">Issues</div>
        </CardContent>
      </Card>
      <Card className="bg-zinc-900 border-zinc-800">
        <CardContent className="pt-4 md:pt-6 text-center">
          <div className="text-2xl md:text-3xl font-bold text-red-400">{criticalIssues}</div>
          <div className="text-xs md:text-sm text-zinc-500">Critical</div>
        </CardContent>
      </Card>
      <Card className="bg-zinc-900 border-zinc-800">
        <CardContent className="pt-4 md:pt-6 text-center">
          <div className="text-2xl md:text-3xl font-bold text-emerald-400">{repos.filter((r) => r.enabled).length}</div>
          <div className="text-xs md:text-sm text-zinc-500">Repos</div>
        </CardContent>
      </Card>
    </div>
  );
}
