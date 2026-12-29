"use client";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useState } from "react";
import type {
  ChartSeries,
  ChartSpec,
  ChartYKind,
  CommunityHealthViewModel,
  SurfaceTag,
  TransparencySummary,
} from "@/lib/data/trust-safety";

// ── value formatting (mirrors the data layer's display rules; NULL → "—") ──

const NULL_DISPLAY = "—";

function formatY(kind: ChartYKind, value: number): string {
  if (kind === "percent") return `${(value * 100).toFixed(0)}%`;
  if (kind === "hours") return `${value}h`;
  return `${value}`;
}

function formatTooltip(kind: ChartYKind, value: number | null): string {
  if (value === null || value === undefined) return NULL_DISPLAY;
  return formatY(kind, value);
}

// ── surface filter ──

const SURFACE_OPTIONS: { id: SurfaceTag; label: string }[] = [
  { id: "all", label: "All" },
  { id: "listing", label: "Listing" },
  { id: "forum", label: "Forum" },
];

function visibleSeries(series: readonly ChartSeries[], surface: SurfaceTag): ChartSeries[] {
  if (surface === "all") return [...series];
  // Series tagged "all" (platform-level, e.g. appeal reversal) stay visible;
  // per-surface series filter to the selection.
  return series.filter((s) => s.surface === surface || s.surface === "all");
}

// ── chart card ──

function CommunityHealthChart({ spec, surface }: { spec: ChartSpec; surface: SurfaceTag }) {
  const series = visibleSeries(spec.series, surface);
  const data = (series[0]?.points ?? []).map((point, i) => {
    const row: Record<string, number | string | null> = { period: point.period };
    for (const s of series) {
      row[s.id] = s.points[i]?.value ?? null;
    }
    return row;
  });
  const allNull = series.length > 0 && series.every((s) => s.points.every((p) => p.value === null));

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{spec.title}</CardTitle>
        <p className="text-xs text-muted-foreground">{spec.note}</p>
      </CardHeader>
      <CardContent>
        {allNull ? (
          <div className="flex h-[260px] items-center justify-center">
            <div className="text-center space-y-1">
              <p className="text-sm text-muted-foreground">{NULL_DISPLAY} — no values recorded for this selection</p>
              <p className="text-xs text-muted-foreground">
                Coverage gap, not zero. Values appear once the recorder writes them.
              </p>
            </div>
          </div>
        ) : (
          <ResponsiveContainer width="100%" height={260}>
            <LineChart data={data} margin={{ top: 8, right: 12, bottom: 4, left: 0 }}>
              <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
              <XAxis dataKey="period" tick={{ fontSize: 11 }} />
              <YAxis tick={{ fontSize: 11 }} tickFormatter={(v: number) => formatY(spec.yKind, v)} width={48} />
              <Tooltip
                formatter={(value: unknown, name: unknown) => [
                  formatTooltip(spec.yKind, typeof value === "number" ? value : null),
                  String(name),
                ]}
                contentStyle={{ fontSize: 12 }}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              {series.map((s) => (
                <Line
                  key={s.id}
                  type="monotone"
                  dataKey={s.id}
                  name={s.label}
                  stroke={s.surface === "forum" ? "var(--chart-2, #f97316)" : "var(--chart-1, #3b82f6)"}
                  strokeDasharray={s.dashed ? "6 4" : undefined}
                  strokeWidth={2}
                  dot={{ r: 2 }}
                  connectNulls={false}
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  );
}

// ── KPI tiles ──

function KpiTiles({ viewModel }: { viewModel: CommunityHealthViewModel }) {
  return (
    <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4">
      {viewModel.kpis.map((tile) => (
        <Card key={tile.id}>
          <CardContent className="pt-4">
            <p className="text-xs text-muted-foreground">{tile.label}</p>
            <p className="text-2xl font-bold mt-1">{tile.value}</p>
            {tile.sublabel ? <p className="text-[11px] text-muted-foreground mt-1">{tile.sublabel}</p> : null}
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

// ── quarterly transparency summary ──

const TRANSPARENCY_ROWS: { label: string; key: keyof TransparencySummary }[] = [
  { label: "Notices received (total)", key: "noticesTotal" },
  { label: "Notices — listings", key: "noticesListing" },
  { label: "Notices — forum", key: "noticesForum" },
  { label: "Listings hidden", key: "listingsHidden" },
  { label: "Listings removed", key: "listingsRemoved" },
  { label: "Warnings sent", key: "warningsSent" },
  { label: "Forum posts removed", key: "forumPostsRemoved" },
  { label: "Forum comments removed", key: "forumCommentsRemoved" },
  { label: "Forum posts locked", key: "forumPostsLocked" },
  { label: "Users banned", key: "usersBanned" },
  { label: "Forum users banned", key: "forumUsersBanned" },
  { label: "Forum users muted", key: "forumUsersMuted" },
  { label: "ART24 cause breakdown", key: "art24Cause" },
  { label: "Authority orders (info / injunction)", key: "authorityOrders" },
  { label: "Appeals received", key: "appealsReceived" },
  { label: "Appeals upheld", key: "appealsUpheld" },
  { label: "Appeals rejected", key: "appealsRejected" },
  { label: "Appeals closed", key: "appealsClosed" },
  { label: "Notice median (hours)", key: "noticeMedianHours" },
  { label: "Appeal median (hours)", key: "appealMedianHours" },
];

function TransparencyPanel({ title, summary }: { title: string; summary: TransparencySummary }) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <p className="text-xs text-muted-foreground">
          Period from {summary.periodLabel}
          {summary.generatedAt
            ? ` · generated ${summary.generatedAt.slice(0, 10)}`
            : " · quarter-to-date (live compute)"}
        </p>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-2">
          {TRANSPARENCY_ROWS.map((row) => (
            <div key={row.key} className="flex items-baseline justify-between gap-2 border-b border-border/50 pb-1">
              <dt className="text-xs text-muted-foreground">{row.label}</dt>
              <dd className="text-sm font-medium tabular-nums">{summary[row.key]}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

// ── root ──

export function CommunityHealthDashboard({ viewModel }: { viewModel: CommunityHealthViewModel }) {
  const [surface, setSurface] = useState<SurfaceTag>("all");

  if (viewModel.error) {
    return (
      <Card className="border-destructive/50">
        <CardContent className="pt-6">
          <p className="text-sm text-destructive">{viewModel.error}</p>
        </CardContent>
      </Card>
    );
  }

  if (viewModel.empty) {
    return (
      <Card>
        <CardContent className="pt-6 space-y-2">
          <p className="text-sm font-medium">No snapshots recorded yet</p>
          <p className="text-xs text-muted-foreground">
            The weekly recorder (pg_cron 45 4 * * 1) has not written any community-health snapshots. Nothing to chart —
            zeros would be fabrication.
          </p>
        </CardContent>
      </Card>
    );
  }

  const reversalChart = viewModel.charts.find((c) => c.id === "appeal-reversal");
  const otherCharts = viewModel.charts.filter((c) => c.id !== "appeal-reversal");

  return (
    <div className="space-y-6">
      {viewModel.stale ? (
        <Badge variant="destructive">
          stale — weekly recorder may not have run (latest generated{" "}
          {viewModel.latestGeneratedAt?.slice(0, 10) ?? "unknown"})
        </Badge>
      ) : null}

      <KpiTiles viewModel={viewModel} />

      <div className="flex gap-1" role="group" aria-label="Surface filter">
        {SURFACE_OPTIONS.map((option) => (
          <Button
            key={option.id}
            variant={surface === option.id ? "default" : "outline"}
            size="sm"
            onClick={() => setSurface(option.id)}
          >
            {option.label}
          </Button>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {otherCharts.map((spec) => (
          <CommunityHealthChart key={spec.id} spec={spec} surface={surface} />
        ))}
        {reversalChart ? (
          <div className="space-y-2">
            <CommunityHealthChart spec={reversalChart} surface={surface} />
            {viewModel.appealsLatestCounts ? (
              <p className="text-xs text-muted-foreground px-1">
                Latest week: {viewModel.appealsLatestCounts.upheld} upheld · {viewModel.appealsLatestCounts.rejected}{" "}
                rejected · {viewModel.appealsLatestCounts.closed} closed
              </p>
            ) : null}
          </div>
        ) : null}
      </div>

      {viewModel.transparency ? (
        <TransparencyPanel title="Quarterly transparency snapshot" summary={viewModel.transparency} />
      ) : null}
      {viewModel.transparencyQtd ? (
        <TransparencyPanel title="Current quarter (to date)" summary={viewModel.transparencyQtd} />
      ) : null}
    </div>
  );
}

export default CommunityHealthDashboard;
