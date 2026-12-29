"use client";

import { fetchCohortRetentionState } from "@/app/actions/analytics-data";
import type { CohortRetentionState } from "@/lib/data/analytics";
import { Skeleton } from "@/components/ui/skeleton";
import { AlertCircle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

function formatRate(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

function formatDelta(current: number, baseline: number): string {
  const deltaPp = (current - baseline) * 100;
  const sign = deltaPp >= 0 ? "+" : "";
  return `${sign}${deltaPp.toFixed(1)}pp`;
}

function StatCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border bg-muted/30 p-3">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
    </div>
  );
}

/**
 * Weekly cohort-retention slice of the admin analytics dashboard
 * (backend t_4c54a967). Reads the latest evaluable signup week through the
 * cohort_retention_drop_state RPC via the fetchCohortRetentionState server
 * action; aggregate-only, no PII. The RPC is fail-open: a null state means
 * there is no evaluable week yet (no baseline, or the table is stale), which
 * is a normal resting state, not an error.
 */
export function CohortRetentionPanel() {
  const [state, setState] = useState<CohortRetentionState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const result = await fetchCohortRetentionState();
    if (result.success) {
      setState(result.data);
    } else {
      setError(result.error.message);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="rounded-lg border bg-card p-6">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">Weekly cohort retention</h2>
          <p className="text-sm text-muted-foreground">
            Signup to first-claim rate for the latest evaluable week, against the trailing baseline.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm hover:bg-muted disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          Refresh
        </button>
      </div>

      <div className="mt-4">
        {loading ? (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
          </div>
        ) : error ? (
          <div className="flex items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {error}
          </div>
        ) : state === null ? (
          <div className="rounded-lg border bg-muted/30 p-3 text-sm text-muted-foreground">
            No evaluable cohort week yet. The weekly recorder has not landed a recent complete week, or the baseline is
            still forming.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatCell label="Cohort week" value={state.cohortWeek} />
            <StatCell label="Signups" value={String(state.signups)} />
            <StatCell label="First-claim rate" value={formatRate(state.firstClaimRate)} />
            <StatCell
              label="vs baseline"
              value={`${formatDelta(state.firstClaimRate, state.baselineRate)} (baseline ${formatRate(state.baselineRate)})`}
            />
            <StatCell label="First claims" value={String(state.firstClaims)} />
            <StatCell label="Baseline weeks" value={String(state.baselineWeeks)} />
            <StatCell label="Min cohort" value={String(state.minCohort)} />
          </div>
        )}
      </div>
    </div>
  );
}
