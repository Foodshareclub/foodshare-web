/**
 * Alert Check Functions
 *
 * Individual threshold probes (error rate, latency, circuits, logins,
 * vault, pool). Extracted from `api-v1-alerts/index.ts` — no logic changes.
 */

import { AI_BUDGET_ZERO_UUID } from "../../_shared/ai-budget.ts";
import { logger } from "../../_shared/logger.ts";
import type { getSupabaseClient } from "../../_shared/supabase.ts";
import type { AlertCondition, AlertSeverity, AlertThresholds, AlertType } from "./types.ts";

type Supabase = ReturnType<typeof getSupabaseClient>;

export async function checkErrorRate(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase.rpc("get_server_error_rate", {
      p_minutes: 5,
    });
    if (error || !data) return null;

    const metrics = Array.isArray(data) ? data[0] : data;
    if (!metrics) return null;

    // `get_server_error_rate` returns one row with zeroes even when the client-request
    // table has no rows. That zero is a fallback, not a measured 0% error
    // rate, so there is nothing to compare against the threshold.
    if ((Number(metrics.total_requests) || 0) === 0) return null;

    // Tiny windows make one stray 5xx look like a 2-3% rate and page the
    // operator for a single scheduler call (Dec-27: 1/36 requests = 2.8%
    // critical). Until the window carries a real sample the error-rate
    // check stays silent (env ALERT_ERROR_RATE_MIN_REQUESTS overrides).
    if ((Number(metrics.total_requests) || 0) < thresholds.errorRateMinSamples) return null;

    const errorRate = parseFloat(String(metrics.error_rate || 0));

    if (errorRate > thresholds.errorRatePercent) {
      return {
        type: "error_rate_high",
        severity: errorRate > thresholds.errorRatePercent * 2 ? "critical" : "warning",
        message: `Server error rate ${
          errorRate.toFixed(1)
        }% exceeds threshold ${thresholds.errorRatePercent}% (${metrics.error_count}/${metrics.total_requests} requests in 5m)`,
        value: errorRate,
        threshold: thresholds.errorRatePercent,
        details: {
          total_requests: metrics.total_requests,
          error_count: metrics.error_count,
          window_minutes: 5,
        },
      };
    }
    return null;
  } catch (error) {
    logger.error("Error checking error rate", { error });
    return null;
  }
}

export async function checkLatency(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const [latency, requests] = await Promise.all([
      supabase.rpc("get_p95_latency", { p_minutes: 5 }),
      supabase.rpc("get_error_rate", { p_minutes: 5 }),
    ]);
    if (latency.error || requests.error) return null;

    // A p95 computed from an empty client-request window is 0ms, not a fast
    // service. Require at least one reported request in the same window.
    const requestRow = (Array.isArray(requests.data) ? requests.data[0] : requests.data) as {
      total_requests?: number;
    } | undefined;
    if ((Number(requestRow?.total_requests) || 0) === 0) return null;

    const p95 = typeof latency.data === "number" ? latency.data : 0;

    if (p95 > thresholds.p95LatencyMs) {
      return {
        type: "latency_high",
        severity: p95 > thresholds.p95LatencyMs * 2 ? "critical" : "warning",
        message: `P95 latency ${p95}ms exceeds threshold ${thresholds.p95LatencyMs}ms`,
        value: p95,
        threshold: thresholds.p95LatencyMs,
        details: { window_minutes: 5 },
      };
    }
    return null;
  } catch (error) {
    logger.error("Error checking latency", { error });
    return null;
  }
}

export async function checkCircuitBreakers(
  supabase: Supabase,
): Promise<AlertCondition[]> {
  try {
    // `metrics.circuit_status` never existed. That relation is absent from the
    // catalog, so the query 404'd against PostgREST, `error` was set, and this
    // function returned [] on every run: circuit-breaker alerts were silently
    // dead rather than merely mislabelled. The open circuits live in
    // `email_circuit_breaker_state`, where the name is `provider` and the count
    // is `failures`. The payload keys are left as they were so the
    // AlertCondition contract its consumers already read is unchanged.
    const { data, error } = await supabase
      .from("email_circuit_breaker_state")
      .select("provider, state, failures, updated_at")
      .eq("state", "open");

    if (error || !data) return [];

    return data.map((circuit) => ({
      type: "circuit_breaker_open" as AlertType,
      severity: "critical" as AlertSeverity,
      message: `Circuit breaker '${circuit.provider}' is OPEN`,
      value: circuit.failures,
      threshold: 0,
      details: {
        circuit_name: circuit.provider,
        failure_count: circuit.failures,
        last_change: circuit.updated_at,
      },
    }));
  } catch (error) {
    logger.error("Error checking circuit breakers", { error });
    return [];
  }
}

export async function checkLoginSpike(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase.rpc("get_login_spike_stats", {
      p_current_window_minutes: 30,
      p_baseline_window_hours: 24,
    });

    if (error || !data) return null;

    const stats = Array.isArray(data) ? data[0] : data;
    if (!stats) return null;

    // Same coercion as checkErrorRate above. The RPC's return type does not
    // describe these columns, so the value arrives as an untyped scalar; going
    // through String also means a null or a stringified number from the
    // database cannot make `.toFixed()` below throw.
    const multiplier = parseFloat(String(stats.spike_multiplier ?? 0));

    if (multiplier > thresholds.failedLoginMultiplier) {
      return {
        type: "login_spike",
        severity: "critical",
        message: `Failed login spike: ${multiplier.toFixed(1)}x normal rate`,
        value: multiplier,
        threshold: thresholds.failedLoginMultiplier,
        details: {
          current_failures: stats.current_failures,
          baseline_failures: stats.baseline_failures,
          window_minutes: 30,
        },
      };
    }
    return null;
  } catch (error) {
    logger.error("Error checking login spike", { error });
    return null;
  }
}

export async function checkVaultFailures(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase.rpc("get_vault_failure_count", {
      p_hours: 1,
    });
    if (error) return null;

    const failures = typeof data === "number" ? data : 0;

    if (failures > thresholds.vaultFailuresPerHour) {
      return {
        type: "vault_failures",
        severity: "critical",
        message: `${failures} vault access failures in last hour`,
        value: failures,
        threshold: thresholds.vaultFailuresPerHour,
        details: { window_hours: 1 },
      };
    }
    return null;
  } catch (error) {
    logger.error("Error checking vault failures", { error });
    return null;
  }
}

export async function checkConnectionPool(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase.rpc("get_connection_pool_stats");
    if (error || !data) return null;

    const stats = Array.isArray(data) ? data[0] : data;
    if (!stats) return null;

    const utilization = parseFloat(String(stats.utilization_percent ?? 0));

    if (utilization > thresholds.connectionPoolPercent) {
      return {
        type: "connection_pool_exhaustion",
        severity: utilization > 90 ? "critical" : "warning",
        message: `Connection pool at ${utilization.toFixed(0)}% utilization`,
        value: utilization,
        threshold: thresholds.connectionPoolPercent,
        details: {
          total_connections: stats.total_connections,
          active_connections: stats.active_connections,
        },
      };
    }
    return null;
  } catch (error) {
    logger.error("Error checking connection pool", { error });
    return null;
  }
}

export async function checkEnrichQueueDepth(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const { count: pending, error } = await supabase
      .from("listing_enrich_queue")
      .select("*", { count: "exact", head: true })
      .eq("status", "pending");
    if (error || pending === null) return null;

    if (pending > thresholds.enrichQueuePendingMax) {
      // Triage detail: processing depth distinguishes a backed-up worker from
      // a dead one (t_5e3e75a9 failure shape).
      const { count: processing } = await supabase
        .from("listing_enrich_queue")
        .select("*", { count: "exact", head: true })
        .eq("status", "processing");
      return {
        type: "enrich_queue_pending_high",
        severity: pending > thresholds.enrichQueuePendingMax * 5 ? "critical" : "warning",
        message:
          `listing_enrich_queue pending depth ${pending} exceeds ${thresholds.enrichQueuePendingMax} (processing: ${
            processing ?? "?"
          })`,
        value: pending,
        threshold: thresholds.enrichQueuePendingMax,
        details: { processing: processing ?? 0 },
      };
    }
    return null;
  } catch (error) {
    logger.error("Error checking enrich queue depth", { error });
    return null;
  }
}

/**
 * AI budget battery (design doc t_06350342 §3.3): per feature, today's
 * global counter vs its daily cap. ≥ warn ratio → `ai-budget: <feature> at
 * <pct>%` (cooldown-respecting via the shared filter); ≥ critical ratio →
 * critical + the feature's degrade flag flips on (edges read the
 * degradation state from feature_flags without re-querying counters).
 * Below the warn ratio an already-flipped flag flips back off (recovery).
 */
export async function checkAiBudgets(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition[]> {
  try {
    const today = new Date().toISOString().slice(0, 10);
    const [
      { data: configs, error: configErr },
      { data: counters, error: counterErr },
    ] = await Promise.all([
      supabase
        .from("ai_budget_config")
        .select("feature, unit, global_daily_limit, enabled")
        .eq("enabled", true),
      supabase
        .from("ai_budget_counters")
        .select("feature, used")
        .eq("subject", AI_BUDGET_ZERO_UUID)
        .eq("bucket_date", today),
    ]);
    if (configErr || counterErr) return [];

    const usedByFeature = new Map<string, number>();
    for (const row of counters ?? []) {
      usedByFeature.set(String(row.feature), Number(row.used) || 0);
    }

    const conditions: AlertCondition[] = [];
    for (const cfg of configs ?? []) {
      const limit = Number(cfg.global_daily_limit);
      if (!Number.isFinite(limit) || limit <= 0) continue; // uncapped feature
      const feature = String(cfg.feature);
      const used = usedByFeature.get(feature) ?? 0;
      const ratio = used / limit;

      // Degrade flag: on at/above the critical ratio, off below the warn
      // ratio (recovery). Never fatal to the battery.
      const degraded = ratio >= thresholds.aiBudgetCriticalRatio;
      const shouldHoldFlag = degraded || ratio < thresholds.aiBudgetWarnRatio;
      if (shouldHoldFlag) {
        try {
          await supabase.from("feature_flags").upsert({
            flag_key: `ai_budget_degraded_${feature}`,
            display_name: `AI budget degraded: ${feature}`,
            enabled: degraded,
            metadata: {
              used,
              global_daily_limit: limit,
              ratio: Number(ratio.toFixed(4)),
              flipped_at: new Date().toISOString(),
            },
            updated_at: new Date().toISOString(),
          }, { onConflict: "flag_key" });
        } catch (error) {
          logger.error(`AI budget degrade flag flip failed for ${feature}`, {
            error,
          });
        }
      }

      if (ratio >= thresholds.aiBudgetWarnRatio) {
        const pct = Math.round(ratio * 100);
        conditions.push({
          type: "ai_budget_high",
          severity: (degraded ? "critical" : "warning") as AlertSeverity,
          message: `ai-budget: ${feature} at ${pct}%`,
          value: pct,
          threshold: Math.round(thresholds.aiBudgetWarnRatio * 100),
          details: {
            feature,
            used,
            global_daily_limit: limit,
            unit: cfg.unit,
          },
        });
      }
    }
    return conditions;
  } catch (error) {
    logger.error("Error checking AI budgets", { error });
    return [];
  }
}

/**
 * Row-count delta anomaly detection (t_45aadfc3).
 *
 * A sudden jump or drop in a core table's row count is the signature of a
 * runaway write loop, a broken backfill, or an accidental mass delete.
 * Samples come from the pg_cron sampler (capture_row_count_snapshots);
 * this check compares the newest consecutive pair per watched table and
 * alerts when |delta| exceeds the threshold.
 *
 * Deploy-window correlation: migrations legitimately move row counts
 * (backfills, cleanup, idempotency collapses), so any delta overlapping a
 * recorded deploy window is suppressed — deploy.sh records the window
 * around the migrate stage. An unclosed window counts as open for at most
 * 2 hours (recent_deploy_windows), so a crashed deploy cannot suppress
 * the check forever.
 *
 * Fails open: if the RPCs are unavailable (e.g. before the migration is
 * applied) or there are fewer than two samples yet, no alert is raised.
 */
export async function checkRowCountDeltas(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const windowMinutes = thresholds.rowCountWindowMinutes;

    // Deploy-window correlation first: a window overlapping the detection
    // window suppresses the check entirely.
    const since = new Date(Date.now() - windowMinutes * 60_000).toISOString();
    const { data: windows, error: windowsError } = await supabase.rpc(
      "recent_deploy_windows",
      { p_since: since },
    );
    if (!windowsError && Array.isArray(windows) && windows.length > 0) {
      logger.info("Row-count delta check suppressed by deploy window", {
        windows: windows.length,
      });
      return null;
    }

    const { data: deltas, error } = await supabase.rpc(
      "row_count_snapshot_deltas",
      {
        p_window_minutes: windowMinutes,
      },
    );
    if (error) {
      // Fail open: the RPC is missing (migration not applied yet) or the
      // read broke. A monitor that pages on its own outage is worse than
      // no monitor.
      logger.error("Error reading row-count deltas", { error });
      return null;
    }
    if (!Array.isArray(deltas) || deltas.length === 0) return null;

    interface DeltaRow {
      table_name: string;
      current_count: number | string;
      previous_count: number | string;
      delta: number | string;
    }
    const rows = deltas as unknown as DeltaRow[];
    const breached = rows.filter(
      (d) => Math.abs(Number(d.delta)) > thresholds.rowCountDeltaMax,
    );
    if (breached.length === 0) return null;

    // One alert per check (the handler collects one condition per check):
    // the largest |delta| leads, every breached table is listed in details.
    const worst = breached.reduce((a, b) =>
      Math.abs(Number(b.delta)) > Math.abs(Number(a.delta)) ? b : a
    );
    const worstDelta = Number(worst.delta);

    return {
      type: "row_count_delta_anomaly",
      severity: Math.abs(worstDelta) > thresholds.rowCountDeltaMax * 5 ? "critical" : "warning",
      message:
        `${worst.table_name} row count delta ${
          worstDelta > 0 ? "+" : ""
        }${worstDelta} in ${windowMinutes}m ` +
        `(${worst.previous_count} -> ${worst.current_count}); breached: ${
          breached
            .map((b) => b.table_name)
            .join(", ")
        }`,
      value: Math.abs(worstDelta),
      threshold: thresholds.rowCountDeltaMax,
      details: {
        window_minutes: windowMinutes,
        breached: breached.map((b) => ({
          table_name: b.table_name,
          delta: Number(b.delta),
          previous_count: Number(b.previous_count),
          current_count: Number(b.current_count),
        })),
      },
    };
  } catch (error) {
    logger.error("Error checking row-count deltas", { error });
    return null;
  }
}

/**
 * Retention violation check (t_17596f22).
 *
 * Reads public.retention_violations(): one row per table in the active
 * retention schedule whose rows live past retention_days + grace_days.
 * Any non-empty result means an enforcer is not keeping its promise —
 * GDPR storage limitation — so the whole result pages as one alert.
 *
 * Fails open: if the RPC is unavailable (migration not applied yet) or the
 * read breaks, no alert is raised. A monitor that pages on its own outage
 * is worse than no monitor (house pattern, checkRowCountDeltas).
 */
export async function checkRetentionViolations(
  supabase: Supabase,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase.rpc("retention_violations");
    if (error) {
      logger.error("Error reading retention violations", { error });
      return null;
    }
    if (!Array.isArray(data) || data.length === 0) return null;

    interface ViolationRow {
      table_name: string;
      overdue_rows: number | string;
      window_days: number | string;
    }
    const rows = (data as unknown as ViolationRow[]).map((r) => ({
      table_name: r.table_name,
      overdue_rows: Number(r.overdue_rows),
      window_days: Number(r.window_days),
    }));

    // One alert per check: the largest overdue count leads, every violating
    // table is listed in details.
    const worst = rows.reduce((
      a,
      b,
    ) => (b.overdue_rows > a.overdue_rows ? b : a));
    const totalOverdue = rows.reduce((sum, r) => sum + r.overdue_rows, 0);

    return {
      type: "retention_violation",
      severity: "warning",
      message: `${worst.table_name} has ${worst.overdue_rows} rows past its ` +
        `${worst.window_days}d retention window; ${rows.length} table(s) ` +
        `breaching, ${totalOverdue} rows overdue total`,
      value: totalOverdue,
      threshold: 0,
      details: {
        violations: rows,
      },
    };
  } catch (error) {
    logger.error("Error checking retention violations", { error });
    return null;
  }
}

/**
 * Retention-enforcer cron health check (t_62e5af9b).
 *
 * Reads public.retention_enforcer_health(): one row per active retention
 * cron job that is FAILING (>=2 consecutive non-succeeded runs) or OVERDUE
 * (cadence-aware: hourly+ -> 4h, daily -> 48h since newest run; weekly+
 * exempt; first-run grace). The _analytics log-retention backlog ran
 * invisible for days because retention_violations() only sees the
 * application database — pg_cron's run history (cron.job_run_details) lives
 * in the postgres DB and covers every retention job regardless of which
 * database it dispatches into. Any non-empty result pages as one alert;
 * existing thresholds untouched.
 *
 * Fails open: if the RPC is unavailable (migration not applied) or the read
 * breaks, no alert is raised. A monitor that pages on its own outage is
 * worse than no monitor (house pattern, checkRowCountDeltas).
 */
export async function checkRetentionEnforcerHealth(
  supabase: Supabase,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase.rpc("retention_enforcer_health");

    if (error) {
      logger.error("Error reading retention enforcer health", { error });
      return null;
    }
    if (!Array.isArray(data) || data.length === 0) {
      return null;
    }

    interface EnforcerRow {
      jobid: number | string;
      jobname: string;
      schedule: string;
      last_run_at: string | null;
      consecutive_failures: number | string;
      reason: string;
      last_error: string | null;
    }

    const rows = (data as unknown as EnforcerRow[]).map((r) => ({
      jobid: Number(r.jobid),
      jobname: r.jobname,
      schedule: r.schedule,
      last_run_at: r.last_run_at,
      consecutive_failures: Number(r.consecutive_failures),
      reason: r.reason,
      last_error: r.last_error,
    }));

    const worstConsecutive = rows.reduce(
      (worst, r) => r.consecutive_failures > worst ? r.consecutive_failures : worst,
      0,
    );
    const failing = rows.filter((r) => r.reason === "failing");
    const overdue = rows.filter((r) => r.reason === "overdue");

    const parts: string[] = [];
    if (failing.length > 0) {
      parts.push(
        `${failing.length} retention cron job(s) failing: ` +
          failing
            .map(
              (r) =>
                `${r.jobname} (${r.consecutive_failures} consecutive; ${
                  r.last_error ?? "no error captured"
                })`,
            )
            .join("; "),
      );
    }
    if (overdue.length > 0) {
      parts.push(
        `${overdue.length} retention cron job(s) overdue: ` +
          overdue
            .map(
              (r) => `${r.jobname} (last run ${r.last_run_at ?? "none in window"})`,
            )
            .join("; "),
      );
    }

    return {
      type: "retention_enforcer_unhealthy",
      severity: "warning",
      message: parts.join(" | "),
      value: worstConsecutive,
      threshold: 0, // any non-empty RPC result pages
      details: {
        enforcers: rows,
      },
    };
  } catch (error) {
    logger.error("Error checking retention enforcer health", { error });
    return null;
  }
}

/**
 * Appeal SLA breach check (t_04a05c5d).
 *
 * Reads the live pending/under_review appeals queue and ages every row
 * against the named SLA target (168h / 7 days — REPORTING_AND_APPEALS.md:38,
 * DB twin metrics.appeal_sla_target_hours()). Any appeal past the target is
 * a breach; the oldest age sets severity (past the critical multiplier it is
 * critical). The monthly budget view of the same gauge lives in
 * metrics.appeal_sla_monthly (recorded by the appeal-sla-monthly cron job)
 * and the monthly review ritual (docs/APPEAL_SLA_MONTHLY_REVIEW_2026-12-20.md).
 *
 * Fails open: if the table read breaks (migration not applied yet, outage),
 * no alert is raised — a monitor that pages on its own outage is worse than
 * no monitor (house pattern, checkRowCountDeltas).
 */
export async function checkAppealSlaBreach(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase
      .from("appeals")
      .select("created_at")
      .in("status", ["pending", "under_review"]);
    if (error) {
      logger.error("Error reading pending appeals for SLA check", { error });
      return null;
    }
    if (!Array.isArray(data) || data.length === 0) return null;

    const targetMs = thresholds.appealSlaTargetHours * 3_600_000;
    const nowMs = Date.now();
    const agesMs = (data as unknown as { created_at: string }[])
      .map((row) => nowMs - new Date(row.created_at).getTime())
      .filter((ms) => Number.isFinite(ms) && ms > targetMs);
    if (agesMs.length === 0) return null;

    const oldestAgeMs = Math.max(...agesMs);
    const oldestAgeHours = Math.round(oldestAgeMs / 3_600_000);
    const severity: AlertSeverity =
      oldestAgeMs > targetMs * thresholds.appealSlaCriticalAgeMultiplier ? "critical" : "warning";

    return {
      type: "appeal_sla_breach",
      severity,
      message: `${agesMs.length} appeal(s) pending past the ${thresholds.appealSlaTargetHours}h ` +
        `SLA target (oldest ${oldestAgeHours}h)`,
      value: oldestAgeHours,
      threshold: thresholds.appealSlaTargetHours,
      details: {
        breach_count: agesMs.length,
        pending_total: data.length,
        target_hours: thresholds.appealSlaTargetHours,
        oldest_pending_age_hours: oldestAgeHours,
      },
    };
  } catch (error) {
    logger.error("Error checking appeal SLA", { error });
    return null;
  }
}

/**
 * Weekly cohort retention drop check (t_4c54a967).
 *
 * Reads public.cohort_retention_drop_state (SECURITY DEFINER, service_role
 * only — the metrics schema is outside PGRST_DB_SCHEMAS, so the edge cannot
 * read the table directly). The RPC returns one row when the state is
 * evaluable: the latest signup week with >= p_min_cohort signups, its
 * first-claim rate, and the trailing baseline mean. Zero rows = not
 * evaluable (no week, no baseline, or the recorder is stale) — fail open,
 * per the row-count-delta precedent: a monitor that pages on its own outage
 * is worse than no monitor.
 *
 * Fires when the latest rate < (1 - dropThreshold) x baseline. Severity:
 * warning below a 2x-deeper drop, critical at or beyond it (the same
 * warning/critical banding as the appeal SLA check). Thresholds are the
 * provisional named constants in config.ts (DB twins:
 * metrics.cohort_retention_min_cohort() / _drop_threshold()).
 */
export async function checkCohortRetentionDrop(
  supabase: Supabase,
  thresholds: AlertThresholds,
): Promise<AlertCondition | null> {
  try {
    const { data, error } = await supabase.rpc("cohort_retention_drop_state", {
      p_min_cohort: thresholds.cohortRetentionMinCohort,
    });
    if (error) {
      logger.error("Error reading cohort retention drop state", { error });
      return null;
    }
    if (!Array.isArray(data) || data.length === 0) return null;

    interface StateRow {
      cohort_week: string;
      signups: number | string;
      first_claims: number | string;
      first_claim_rate: number | string;
      baseline_rate: number | string;
      baseline_weeks: number | string;
    }
    const row = data[0] as unknown as StateRow;
    const rate = Number(row.first_claim_rate);
    const baseline = Number(row.baseline_rate);
    if (!Number.isFinite(rate) || !Number.isFinite(baseline) || baseline <= 0) {
      return null;
    }

    const floor = baseline * (1 - thresholds.cohortRetentionDropThreshold);
    if (rate >= floor) return null;

    const dropPct = Math.round((1 - rate / baseline) * 100);
    const signups = Number(row.signups);
    const severity: AlertSeverity = rate < floor / 2 ? "critical" : "warning";

    return {
      type: "cohort_retention_drop",
      severity,
      message: `Cohort retention drop: week ${row.cohort_week} first-claim rate ` +
        `${(rate * 100).toFixed(1)}% vs ${baseline.toFixed(2)} ` +
        `baseline (-${dropPct}%, n=${signups})`,
      value: rate,
      threshold: floor,
      details: {
        cohort_week: row.cohort_week,
        signups,
        first_claims: Number(row.first_claims),
        first_claim_rate: rate,
        baseline_rate: baseline,
        baseline_weeks: Number(row.baseline_weeks),
        drop_threshold: thresholds.cohortRetentionDropThreshold,
        min_cohort: thresholds.cohortRetentionMinCohort,
      },
    };
  } catch (error) {
    logger.error("Error checking cohort retention drop", { error });
    return null;
  }
}
