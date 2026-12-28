"use client";

import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

import type { FunnelStep } from "@/lib/data/analytics";

import { ChartCard, EmptyState } from "../ChartCard";
import { CHART_COLORS } from "./constants";

export function FunnelChart({ funnelData }: { funnelData: FunnelStep[] }) {
  return (
    <ChartCard
      title="Value Loop Funnel"
      subtitle="Track the journey from listing to successful share"
      delay={8}
      minHeight="350px"
    >
      {funnelData.length === 0 ? (
        <EmptyState message="No funnel data yet" />
      ) : (
        <div className="h-[280px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={funnelData} layout="vertical" margin={{ left: 60, right: 30 }}>
              <CartesianGrid strokeDasharray="3 3" horizontal stroke="hsl(var(--border))" />
              <XAxis type="number" hide />
              <YAxis
                dataKey="step"
                type="category"
                axisLine={false}
                tickLine={false}
                tick={{
                  fill: "hsl(var(--foreground))",
                  fontSize: 14,
                  fontWeight: 500,
                }}
              />
              <Tooltip
                cursor={{ fill: "hsl(var(--muted)/0.2)" }}
                contentStyle={{
                  backgroundColor: "hsl(var(--popover))",
                  borderColor: "hsl(var(--border))",
                  borderRadius: "var(--radius)",
                }}
                formatter={(value, name) => {
                  if (name === "dropoff" && typeof value === "number")
                    return [`${(value * 100).toFixed(1)}%`, "Drop-off"];
                  return [value ?? 0, "Count"];
                }}
              />
              <Bar dataKey="count" radius={[0, 8, 8, 0]} barSize={36}>
                {funnelData.map((_, index) => (
                  <Cell
                    // biome-ignore lint/suspicious/noArrayIndexKey: recharts Cell colours are driven purely by funnel stage position; stages are a fixed read-only report
                    key={`cell-${index}`}
                    fill={[CHART_COLORS.primary, CHART_COLORS.secondary, CHART_COLORS.tertiary][index % 3]}
                  />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </ChartCard>
  );
}
