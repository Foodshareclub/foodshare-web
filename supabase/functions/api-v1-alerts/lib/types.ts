/**
 * Alerts Types
 *
 * Alert condition/result/threshold shapes.
 * Extracted from `api-v1-alerts/index.ts` — no changes.
 */

export type AlertType =
  | "error_rate_high"
  | "latency_high"
  | "circuit_breaker_open"
  | "login_spike"
  | "vault_failures"
  | "connection_pool_exhaustion"
  | "service_unhealthy"
  | "enrich_queue_pending_high"
  | "ai_budget_high"
  | "row_count_delta_anomaly"
  | "retention_violation"
  | "appeal_sla_breach"
  | "cohort_retention_drop"
  | "retention_enforcer_unhealthy";

export type AlertSeverity = "critical" | "warning" | "info";

export interface AlertCondition {
  type: AlertType;
  severity: AlertSeverity;
  message: string;
  value: number;
  threshold: number;
  details?: Record<string, unknown>;
}

export interface AlertResult {
  checked_at: string;
  alerts_triggered: number;
  alerts: AlertCondition[];
  notifications_sent: string[];
}

export interface AlertThresholds {
  errorRatePercent: number;
  /** Minimum requests in the window before the error-rate check evaluates. */
  errorRateMinSamples: number;
  p95LatencyMs: number;
  failedLoginMultiplier: number;
  connectionPoolPercent: number;
  vaultFailuresPerHour: number;
  enrichQueuePendingMax: number;
  /** Fraction of the daily global AI budget that fires a warning (0.8). */
  aiBudgetWarnRatio: number;
  /** Fraction at/above which the alert is critical and degrades (1.0). */
  aiBudgetCriticalRatio: number;
  // Row-count delta anomaly detection (t_45aadfc3): |delta| between the two
  // newest samples of one watched table inside the window, in rows.
  rowCountDeltaMax: number;
  rowCountWindowMinutes: number;
  // Appeal SLA aging (t_04a05c5d): a pending/under_review appeal older than
  // the target breaches; past the critical multiplier it is critical. The
  // DB-side twin is metrics.appeal_sla_target_hours() (168) — keep in sync.
  appealSlaTargetHours: number;
  appealSlaCriticalAgeMultiplier: number;
  // Weekly cohort retention drop (t_4c54a967): the latest evaluable
  // signup→first-claim week (signups >= minCohort) fires when its rate falls
  // below (1 - dropThreshold) x the trailing baseline mean. DB-side twins:
  // metrics.cohort_retention_min_cohort() (5) and
  // metrics.cohort_retention_drop_threshold() (0.50) — keep in sync.
  cohortRetentionMinCohort: number;
  cohortRetentionDropThreshold: number;
}
