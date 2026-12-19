/**
 * Alerts Configuration
 *
 * Thresholds, version, and feature flags for api-v1-alerts.
 * Extracted from `api-v1-alerts/index.ts` — no changes.
 */

export const CONFIG = {
  version: "2.3.0",
  alertCooldownMinutes: 15,
  defaultThresholds: {
    // 1% per t_67a4341e: the Dec-2026 posting outage ran 12 days unseen at the
    // old 5% default; env ALERT_ERROR_RATE_PERCENT still overrides per deploy.
    errorRatePercent: 1,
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
  },
  // Sentry → GitHub auto-issues: only fire on new error/fatal issues to avoid spam.
  sentryGitHubEnabled: (Deno.env.get("SENTRY_GITHUB_REPO") || "") !== "" &&
    (Deno.env.get("GITHUB_TOKEN") || "") !== "",
};
