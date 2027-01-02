/**
 * Alerts Configuration
 *
 * Thresholds, version, and feature flags for api-v1-alerts.
 * Extracted from `api-v1-alerts/index.ts` — no changes.
 */

export const CONFIG = {
  version: "2.5.0",
  // 60 minutes, not 15: the alert battery evaluates every 20 minutes, so a
  // 15-minute cooldown expired before the next run and every cycle re-fired
  // (Dec-20: ai_budget_high logged every 20 min while `enrich` sat at 100%).
  // A sustained condition now pages at most once an hour.
  alertCooldownMinutes: 60,
  defaultThresholds: {
    // 1% per t_67a4341e: the Dec-2026 posting outage ran 12 days unseen at the
    // old 5% default; env ALERT_ERROR_RATE_PERCENT still overrides per deploy.
    errorRatePercent: 1,
    // The Dec-27 alert paged CRITICAL for one scheduler 500 in a 36-request
    // window (1/36 = 2.8%). Below this sample the window cannot tell a lone
    // bad request from a real rate, so the error-rate check stays silent.
    // Env ALERT_ERROR_RATE_MIN_REQUESTS still overrides per deploy.
    errorRateMinSamples: 50,
    p95LatencyMs: 2000,
    failedLoginMultiplier: 10,
    connectionPoolPercent: 80,
    vaultFailuresPerHour: 5,
    enrichQueuePendingMax: 100,
    // 80%-of-budget precedent: the DB pool check alerts at 80%; the AI
    // budget battery reuses the same convention (design doc t_06350342
    // §3.3, ALERT_THRESHOLDS 0.8 warning / 1.0 critical+degrade).
    aiBudgetWarnRatio: 0.8,
    aiBudgetCriticalRatio: 1.0,
    // Row-count delta anomaly detection (t_45aadfc3). Prod ran ~0 rows/hr on
    // every watched table in the quiet window probed 2026-12-17, so 250 rows
    // in a 15-minute window is already an extreme outlier — it catches a
    // runaway write loop or a mass delete without paging on normal traffic.
    // Env ALERT_ROW_COUNT_DELTA_MAX / _WINDOW_MINUTES still override per deploy.
    rowCountDeltaMax: 250,
    rowCountWindowMinutes: 15,
    // Appeal SLA target: 168h (7 days), the policy commitment in
    // REPORTING_AND_APPEALS.md:38 ("Appeals are decided within a defined
    // window (target: 7 days)"), t_04a05c5d. DB-side twin:
    // metrics.appeal_sla_target_hours() — keep in sync. Env
    // ALERT_APPEAL_SLA_TARGET_HOURS still overrides per deploy.
    appealSlaTargetHours: 168,
    // Aging band: an appeal past 2x the target (336h / 14 days) is critical,
    // anything past the target is warning. Provisional, named constant
    // (t_4733b426 D1 precedent). Env ALERT_APPEAL_SLA_CRITICAL_MULTIPLIER.
    appealSlaCriticalAgeMultiplier: 2,
    // Weekly cohort retention drop (t_4c54a967): a signup week is evaluable
    // at >= 5 signups (small-estate noise guard); the latest evaluable week
    // fires when its first-claim rate drops >50% relative to the trailing
    // 4-week baseline mean. Provisional, named constants (t_4733b426 D1
    // precedent); DB-side twins metrics.cohort_retention_min_cohort() /
    // _drop_threshold() — keep in sync. Env ALERT_COHORT_RETENTION_MIN_COHORT
    // / _DROP_THRESHOLD still override per deploy.
    cohortRetentionMinCohort: 5,
    cohortRetentionDropThreshold: 0.5,
  },
  // Sentry → GitHub auto-issues: only fire on new error/fatal issues to avoid spam.
  sentryGitHubEnabled: (Deno.env.get("SENTRY_GITHUB_REPO") || "") !== "" &&
    (Deno.env.get("GITHUB_TOKEN") || "") !== "",
};
