"use client";

import { useMemo, useState } from "react";
import {
  cohortState,
  filterRows,
  formatCount,
  formatHours,
  formatPercent,
  isEstimateOnly,
  latestGeneratedAt,
  METRIC_DEFINITIONS,
  METRIC_IDS,
  rateDisplay,
  rowsForAxis,
  timeToClaimDisplay,
  type LiquidityRow,
  type MetricId,
} from "@/lib/marketplace-liquidity";

interface LiquidityDashboardProps {
  rows: LiquidityRow[];
  referenceDate: string;
}

const WINDOW_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "all", label: "All cohorts" },
  { value: "12", label: "Last 12 weeks" },
  { value: "26", label: "Last 26 weeks" },
  { value: "52", label: "Last 52 weeks" },
];

export function LiquidityDashboard({ rows, referenceDate }: LiquidityDashboardProps) {
  const [windowValue, setWindowValue] = useState("all");
  const [matureOnly, setMatureOnly] = useState(false);
  const [metricFocus, setMetricFocus] = useState<MetricId | "all">("all");

  const reference = useMemo(() => new Date(referenceDate), [referenceDate]);
  const generatedAt = latestGeneratedAt(rows);

  const filtered = useMemo(
    () =>
      filterRows(
        rows,
        {
          windowWeeks: windowValue === "all" ? null : Number(windowValue),
          matureOnly,
          metric: metricFocus,
        },
        reference,
      ),
    [rows, windowValue, matureOnly, metricFocus, reference],
  );

  const visibleMetrics = metricFocus === "all" ? METRIC_IDS : [metricFocus];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Marketplace liquidity</h1>
        <p className="text-muted-foreground mt-1">
          Weekly cohorts: claim rate, time-to-claim, donor retention, and repeat rate. Values are read unchanged from{" "}
          <code>metrics.marketplace_liquidity_weekly</code> via <code>public.get_marketplace_liquidity_weekly</code>{" "}
          (migration <code>20270115000000_marketplace_liquidity_weekly</code>); this page only formats and filters them.
        </p>
        <p className="text-sm text-muted-foreground mt-2">
          {generatedAt ? (
            <>
              Last recompute: <time dateTime={generatedAt}>{generatedAt}</time>
            </>
          ) : (
            "No recompute timestamp available."
          )}{" "}
          Definitions:{" "}
          <a
            className="underline"
            href="https://github.com/Foodshareclub/foodshare-backend/blob/main/docs/MARKETPLACE_LIQUIDITY_METRICS_2026-12-19.md"
          >
            MARKETPLACE_LIQUIDITY_METRICS_2026-12-19.md
          </a>
        </p>
      </div>

      <div className="flex flex-wrap items-end gap-4 rounded-lg border bg-card p-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Cohort window</span>
          <select
            aria-label="Cohort window"
            className="rounded-md border bg-background px-2 py-1.5"
            value={windowValue}
            onChange={(event) => setWindowValue(event.target.value)}
          >
            {WINDOW_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Metric</span>
          <select
            aria-label="Metric"
            className="rounded-md border bg-background px-2 py-1.5"
            value={metricFocus}
            onChange={(event) => setMetricFocus(event.target.value as MetricId | "all")}
          >
            <option value="all">All four metrics</option>
            {METRIC_IDS.map((id) => (
              <option key={id} value={id}>
                {METRIC_DEFINITIONS[id].label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2 text-sm">
          <input type="checkbox" checked={matureOnly} onChange={(event) => setMatureOnly(event.target.checked)} />
          Mature cohorts only
        </label>
      </div>

      {rows.length === 0 ? (
        <div className="rounded-lg border bg-card p-6" role="status">
          <h2 className="font-semibold">No cohorts recorded yet</h2>
          <p className="text-sm text-muted-foreground mt-1">
            The weekly recorder has not produced any rows. This is not zero activity — there is no data to display until
            the first recompute lands.
          </p>
        </div>
      ) : (
        visibleMetrics.map((metric) => (
          <MetricPanel
            key={metric}
            metric={metric}
            rows={rowsForAxis(filtered, METRIC_DEFINITIONS[metric].axis)}
            reference={reference}
          />
        ))
      )}
    </div>
  );
}

function MetricPanel({ metric, rows, reference }: { metric: MetricId; rows: LiquidityRow[]; reference: Date }) {
  const definition = METRIC_DEFINITIONS[metric];
  return (
    <section aria-labelledby={`heading-${metric}`} className="rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id={`heading-${metric}`} className="text-lg font-semibold">
          {definition.label}
        </h2>
        <span className="text-xs text-muted-foreground">
          axis: <code>{definition.axis}</code> · {definition.sourceFields}
        </span>
      </div>

      <details className="mt-2 rounded-md border bg-muted/40 p-3 text-sm">
        <summary className="cursor-pointer font-medium">Definition, numerator / denominator, exclusions</summary>
        <dl className="mt-2 space-y-1">
          <div>
            <dt className="font-medium inline">Unit: </dt>
            <dd className="inline">{definition.unit}</dd>
          </div>
          <div>
            <dt className="font-medium inline">Numerator: </dt>
            <dd className="inline">{definition.numerator}</dd>
          </div>
          <div>
            <dt className="font-medium inline">Denominator: </dt>
            <dd className="inline">{definition.denominator}</dd>
          </div>
          <div>
            <dt className="font-medium inline">Window: </dt>
            <dd className="inline">{definition.window}</dd>
          </div>
          <div>
            <dt className="font-medium inline">Exclusions: </dt>
            <dd className="inline">{definition.exclusions}</dd>
          </div>
          <div>
            <dt className="font-medium inline">Maturity: </dt>
            <dd className="inline">{definition.maturity}</dd>
          </div>
          <div>
            <dt className="font-medium inline">Sample-size rule: </dt>
            <dd className="inline">{definition.suppression}</dd>
          </div>
        </dl>
      </details>

      {rows.length === 0 ? (
        <p className="mt-4 text-sm text-muted-foreground" role="status">
          No {definition.label.toLowerCase()} cohorts match the current filters.
        </p>
      ) : (
        <>
          <MetricChart metric={metric} rows={rows} reference={reference} />
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="sr-only">{definition.label} by weekly cohort, oldest first</caption>
              <thead>
                <tr className="border-b text-left">
                  <th scope="col" className="py-2 pr-4">
                    Cohort week
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    State
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    Numerator
                  </th>
                  <th scope="col" className="py-2 pr-4">
                    Denominator
                  </th>
                  {metric === "time-to-claim" ? (
                    <>
                      <th scope="col" className="py-2 pr-4">
                        Median
                      </th>
                      <th scope="col" className="py-2 pr-4">
                        p90
                      </th>
                    </>
                  ) : (
                    <th scope="col" className="py-2 pr-4">
                      Rate
                    </th>
                  )}
                  <th scope="col" className="py-2">
                    Generated
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.axis}-${row.cohort_week}`} className="border-b last:border-0">
                    <td className="py-2 pr-4">
                      {row.cohort_week}
                      {metric === "time-to-claim" && isEstimateOnly(row.cohort_week) ? (
                        <span className="ml-2 text-xs text-muted-foreground">(estimate-only)</span>
                      ) : null}
                    </td>
                    <td className="py-2 pr-4">{cohortState(metric, row.cohort_week, reference)}</td>
                    <td className="py-2 pr-4">{formatCount(row.numer)}</td>
                    <td className="py-2 pr-4">{formatCount(row.denom)}</td>
                    {metric === "time-to-claim" ? (
                      <TimeToClaimCells row={row} />
                    ) : (
                      <td className="py-2 pr-4">
                        <RateCell metric={metric} row={row} />
                      </td>
                    )}
                    <td className="py-2 text-muted-foreground">{row.generated_at ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function RateCell({ metric, row }: { metric: Exclude<MetricId, "time-to-claim">; row: LiquidityRow }) {
  const display = rateDisplay(metric, row);
  switch (display.kind) {
    case "value":
      return <>{formatPercent(display.percent)}</>;
    case "suppressed":
      return (
        <span title={`Suppressed: ${display.reason}`}>
          — <span className="text-xs text-muted-foreground">(suppressed: {display.reason})</span>
        </span>
      );
    case "no-data":
      return <span>no data</span>;
    case "missing":
      return <span>—</span>;
  }
}

function TimeToClaimCells({ row }: { row: LiquidityRow }) {
  const display = timeToClaimDisplay(row);
  if (display.kind === "value") {
    return (
      <>
        <td className="py-2 pr-4">{formatHours(display.medianHours)}</td>
        <td className="py-2 pr-4">{formatHours(display.p90Hours)}</td>
      </>
    );
  }
  const note = display.kind === "suppressed" ? display.reason : "missing";
  return (
    <>
      <td className="py-2 pr-4" title={note}>
        —
      </td>
      <td className="py-2 pr-4" title={note}>
        —
      </td>
    </>
  );
}

/** Bar chart of displayable values only; suppressed / no-data cohorts are gaps, never zero bars. */
function MetricChart({ metric, rows, reference }: { metric: MetricId; rows: LiquidityRow[]; reference: Date }) {
  // Keep x positions tied to cohort order so suppressed / no-data cohorts
  // stay visible as gaps instead of being compressed away.
  const bars = rows.map((row, index) => {
    if (metric === "time-to-claim") {
      const d = timeToClaimDisplay(row);
      return d.kind === "value"
        ? {
            index,
            week: row.cohort_week,
            value: d.medianHours,
            label: `median ${formatHours(d.medianHours)}`,
          }
        : null;
    }
    const d = rateDisplay(metric, row);
    return d.kind === "value"
      ? {
          index,
          week: row.cohort_week,
          value: d.percent,
          label: formatPercent(d.percent),
        }
      : null;
  });
  const points = bars.filter((b): b is NonNullable<(typeof bars)[number]> => b !== null);

  const max = Math.max(1, ...points.map((p) => p.value));
  const width = Math.max(320, rows.length * 28);
  const height = 120;
  const baseline = height - 16;

  return (
    <div className="mt-4">
      <svg
        role="img"
        aria-label={`${METRIC_DEFINITIONS[metric].label} chart: ${points.length} of ${rows.length} cohorts have a displayable value; suppressed and no-data cohorts are gaps, not zeros`}
        viewBox={`0 0 ${width} ${height}`}
        className="w-full"
      >
        <line x1="0" x2={width} y1={baseline} y2={baseline} stroke="currentColor" strokeOpacity="0.3" />
        {points.map((point) => {
          const barHeight = (point.value / max) * (baseline - 8);
          return (
            <g key={point.week}>
              <rect
                x={point.index * 28 + 4}
                y={baseline - barHeight}
                width="20"
                height={barHeight}
                fill="currentColor"
                opacity="0.7"
              />
              <title>
                {point.week} ({cohortState(metric, point.week, reference)}): {point.label}
              </title>
            </g>
          );
        })}
      </svg>
      <p className="text-xs text-muted-foreground">
        Chart plots {metric === "time-to-claim" ? "median time-to-claim (hours)" : "rate (%)"} for displayable cohorts
        only. Suppressed, missing, and no-data cohorts are gaps — see the table for numerator and denominator.
      </p>
    </div>
  );
}
