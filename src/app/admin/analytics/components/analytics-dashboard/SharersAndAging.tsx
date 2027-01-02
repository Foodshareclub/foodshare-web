"use client";

import { Award } from "lucide-react";
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import { cn } from "@/lib/utils";
import type { InventoryAge, TopSharer } from "@/lib/data/analytics";

import { ChartCard, EmptyState } from "../ChartCard";

export function SharersAndAging({ topSharers, ageData }: { topSharers: TopSharer[]; ageData: InventoryAge[] }) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <ChartCard title="Top Food Heroes" subtitle="Most active community members" delay={14}>
        {topSharers.length === 0 ? (
          <EmptyState message="No sharer data yet" />
        ) : (
          <div className="space-y-4">
            {topSharers.map((sharer, index) => (
              <div key={sharer.userId} className="flex items-center gap-4">
                <div
                  className={cn(
                    "w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold",
                    index === 0 && "bg-yellow-500/20 text-yellow-600",
                    index === 1 && "bg-gray-400/20 text-gray-600",
                    index === 2 && "bg-orange-500/20 text-orange-600",
                    index > 2 && "bg-muted text-muted-foreground",
                  )}
                >
                  {index + 1}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">{sharer.nickname || "Anonymous"}</p>
                  <p className="text-sm text-muted-foreground">{sharer.arrangedCount} successful shares</p>
                </div>
                <Award
                  className={cn(
                    "w-5 h-5",
                    index === 0 && "text-yellow-500",
                    index === 1 && "text-gray-400",
                    index === 2 && "text-orange-500",
                    index > 2 && "text-muted-foreground/50",
                  )}
                />
              </div>
            ))}
          </div>
        )}
      </ChartCard>

      <ChartCard title="Inventory Aging" subtitle="How long listings stay active" delay={15}>
        {ageData.length === 0 ? (
          <EmptyState message="No inventory data yet" />
        ) : (
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={ageData} layout="vertical" margin={{ left: 80 }}>
                <CartesianGrid strokeDasharray="3 3" horizontal stroke="hsl(var(--border))" />
                <XAxis type="number" hide />
                <YAxis
                  dataKey="bucket"
                  type="category"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 12 }}
                />
                <Tooltip
                  cursor={{ fill: "hsl(var(--muted)/0.2)" }}
                  contentStyle={{
                    backgroundColor: "hsl(var(--popover))",
                    borderColor: "hsl(var(--border))",
                    borderRadius: "var(--radius)",
                  }}
                />
                <Bar dataKey="count" radius={[0, 4, 4, 0]} barSize={24}>
                  {ageData.map((_, index) => (
                    <Cell
                      // biome-ignore lint/suspicious/noArrayIndexKey: recharts Cell colours are driven purely by inventory-age bucket position; the chart is a fixed read-only report
                      key={`cell-${index}`}
                      fill={["#10B981", "#F59E0B", "#EF4444"][index % 3]}
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </ChartCard>
    </div>
  );
}
