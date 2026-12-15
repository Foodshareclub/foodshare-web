/**
 * Alerts Configuration
 *
 * Thresholds, version, and feature flags for api-v1-alerts.
 * Extracted from `api-v1-alerts/index.ts` — no changes.
 */

export const CONFIG = {
  version: "2.2.0",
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
  },
  // Sentry → GitHub auto-issues: only fire on new error/fatal issues to avoid spam.
  sentryGitHubEnabled: (Deno.env.get("SENTRY_GITHUB_REPO") || "") !== "" &&
    (Deno.env.get("GITHUB_TOKEN") || "") !== "",
};
