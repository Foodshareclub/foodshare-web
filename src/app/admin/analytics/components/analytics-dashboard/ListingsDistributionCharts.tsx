"use client";

import {
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { ListingTypeDistribution, MonthlyGrowth } from "@/lib/data/analytics";

import { ChartCard, EmptyState } from "../ChartCard";
import { CHART_COLORS, PIE_COLORS, TYPE_LABELS } from "./constants";

export function ListingsDistributionCharts({
  growthData,
  typeDistribution,
}: {
  growthData: MonthlyGrowth[];
  typeDistribution: ListingTypeDistribution[];
}) {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <ChartCard title="Listing Activity" subtitle="Monthly new listings" delay={12} className="lg:col-span-2">
        {growthData.length === 0 ? (
          <EmptyState message="No listing data yet" />
        ) : (
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={growthData}>
                <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                <XAxis
                  dataKey="month"
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 12 }}
                />
                <YAxis
                  axisLine={false}
                  tickLine={false}
                  tick={{ fill: "hsl(var(--muted-foreground))", fontSize: 12 }}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--popover))",
                    borderColor: "hsl(var(--border))",
                    borderRadius: "var(--radius)",
                  }}
                />
                <Line
                  type="monotone"
                  dataKey="listings"
                  stroke={CHART_COLORS.tertiary}
                  strokeWidth={2}
                  dot={{ fill: CHART_COLORS.tertiary, strokeWidth: 0, r: 4 }}
                  activeDot={{ r: 6, strokeWidth: 0 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </ChartCard>

      <ChartCard title="Listing Types" subtitle="Distribution by category" delay={13}>
        {typeDistribution.length === 0 ? (
          <EmptyState message="No type data yet" />
        ) : (
          <div className="h-[280px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={typeDistribution.map((d) => ({
                    name: TYPE_LABELS[d.type] || d.type,
                    value: d.count,
                    percentage: d.percentage,
                  }))}
                  cx="50%"
                  cy="50%"
                  innerRadius={60}
                  outerRadius={90}
                  paddingAngle={2}
                  dataKey="value"
                  nameKey="name"
                >
                  {typeDistribution.map((_, index) => (
                    <Cell
                      // biome-ignore lint/suspicious/noArrayIndexKey: recharts Cell colours are driven purely by slice position; the pie is a fixed read-only report
                      key={`cell-${index}`}
                      fill={PIE_COLORS[index % PIE_COLORS.length]}
                    />
                  ))}
                </Pie>
                <Tooltip
                  contentStyle={{
                    backgroundColor: "hsl(var(--popover))",
                    borderColor: "hsl(var(--border))",
                    borderRadius: "var(--radius)",
                  }}
                />
                <Legend verticalAlign="bottom" height={36} iconType="circle" />
              </PieChart>
            </ResponsiveContainer>
          </div>
        )}
      </ChartCard>
    </div>
  );
}
