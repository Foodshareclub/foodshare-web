"use client";

import { cn } from "@/lib/utils";
import type { RetentionCohort } from "@/lib/data/analytics";

import { ChartCard, EmptyState } from "../ChartCard";

export function RetentionCohorts({ cohortData }: { cohortData: RetentionCohort[] }) {
  return (
    <ChartCard title="User Retention" subtitle="Monthly cohort analysis" delay={16}>
      {cohortData.length === 0 ? (
        <EmptyState message="No retention data yet" />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b">
                <th className="text-start py-3 px-4 font-medium">Cohort</th>
                <th className="text-center py-3 px-4 font-medium">Users</th>
                <th className="text-center py-3 px-4 font-medium">Month 1</th>
                <th className="text-center py-3 px-4 font-medium">Month 2</th>
              </tr>
            </thead>
            <tbody>
              {cohortData.slice(0, 6).map((cohort) => {
                const month1Pct = cohort.size > 0 ? (cohort.month1 / cohort.size) * 100 : 0;
                const month2Pct = cohort.size > 0 ? (cohort.month2 / cohort.size) * 100 : 0;
                return (
                  <tr key={cohort.cohort} className="border-b border-border/50">
                    <td className="py-3 px-4 font-medium">{cohort.cohort}</td>
                    <td className="text-center py-3 px-4">{cohort.size}</td>
                    <td className="text-center py-3 px-4">
                      <span
                        className={cn(
                          "inline-block px-2 py-1 rounded text-xs font-medium",
                          month1Pct >= 50 && "bg-emerald-500/20 text-emerald-600",
                          month1Pct >= 25 && month1Pct < 50 && "bg-yellow-500/20 text-yellow-600",
                          month1Pct < 25 && "bg-muted text-muted-foreground",
                        )}
                      >
                        {month1Pct.toFixed(0)}%
                      </span>
                    </td>
                    <td className="text-center py-3 px-4">
                      <span
                        className={cn(
                          "inline-block px-2 py-1 rounded text-xs font-medium",
                          month2Pct >= 50 && "bg-emerald-500/20 text-emerald-600",
                          month2Pct >= 25 && month2Pct < 50 && "bg-yellow-500/20 text-yellow-600",
                          month2Pct < 25 && "bg-muted text-muted-foreground",
                        )}
                      >
                        {month2Pct.toFixed(0)}%
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </ChartCard>
  );
}
