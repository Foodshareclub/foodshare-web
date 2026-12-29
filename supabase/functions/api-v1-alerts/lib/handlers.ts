/**
 * Alerts Route Handlers (check runner + GET/POST dispatch)
 *
 * Extracted from `api-v1-alerts/index.ts` — no logic changes.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import type { createHealthHandler } from "../../_shared/health-handler.ts";
import { logger } from "../../_shared/logger.ts";
import { requireServiceAuth } from "../../_shared/service-auth.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import {
  checkAiBudgets,
  checkAppealSlaBreach,
  checkCircuitBreakers,
  checkCohortRetentionDrop,
  checkConnectionPool,
  checkEnrichQueueDepth,
  checkErrorRate,
  checkLatency,
  checkLoginSpike,
  checkRetentionEnforcerHealth,
  checkRetentionViolations,
  checkRowCountDeltas,
  checkVaultFailures,
} from "./checks.ts";
import { CONFIG } from "./config.ts";
import {
  filterByAlertCooldowns,
  getSlackWebhookUrl,
  logAlerts,
  sendSlackAlert,
  sendTelegramAlert,
} from "./notify.ts";
import type { CheckAlertsRequest } from "./schemas.ts";
import type { AlertCondition, AlertResult, AlertThresholds } from "./types.ts";
import { handleSentryWebhook } from "./webhooks/sentry.ts";
import { handleXcodeCloudWebhook } from "./webhooks/xcode-cloud.ts";

export async function handleCheckAlerts(
  ctx: HandlerContext<CheckAlertsRequest>,
): Promise<Response> {
  const { body, ctx: requestCtx } = ctx;
  // The checks read metrics under RLS. A cron that authenticates with
  // X-Cron-Secret has no user JWT, so the request-scoped client would be
  // anonymous and the reads could silently return null. Use the service
  // client for the check runner itself.
  const supabase = getSupabaseClient();
  const startTime = performance.now();
  const forceCheck = body?.force === true;

  logger.info("Checking alerts", {
    force: forceCheck,
    requestId: requestCtx?.requestId,
  });

  // Load thresholds from environment or use defaults
  const thresholds: AlertThresholds = {
    errorRatePercent: parseFloat(
      Deno.env.get("ALERT_ERROR_RATE_PERCENT") ||
        String(CONFIG.defaultThresholds.errorRatePercent),
    ),
    errorRateMinSamples: parseInt(
      Deno.env.get("ALERT_ERROR_RATE_MIN_REQUESTS") ||
        String(CONFIG.defaultThresholds.errorRateMinSamples),
    ),
    p95LatencyMs: parseInt(
      Deno.env.get("ALERT_P95_LATENCY_MS") ||
        String(CONFIG.defaultThresholds.p95LatencyMs),
    ),
    failedLoginMultiplier: parseFloat(
      Deno.env.get("ALERT_LOGIN_SPIKE_MULTIPLIER") ||
        String(CONFIG.defaultThresholds.failedLoginMultiplier),
    ),
    connectionPoolPercent: parseInt(
      Deno.env.get("ALERT_CONNECTION_POOL_PERCENT") ||
        String(CONFIG.defaultThresholds.connectionPoolPercent),
    ),
    vaultFailuresPerHour: parseInt(
      Deno.env.get("ALERT_VAULT_FAILURES_HOUR") ||
        String(CONFIG.defaultThresholds.vaultFailuresPerHour),
    ),
    enrichQueuePendingMax: parseInt(
      Deno.env.get("ALERT_ENRICH_QUEUE_PENDING_MAX") ||
        String(CONFIG.defaultThresholds.enrichQueuePendingMax),
    ),
    aiBudgetWarnRatio: parseFloat(
      Deno.env.get("ALERT_AI_BUDGET_WARN") ||
        String(CONFIG.defaultThresholds.aiBudgetWarnRatio),
    ),
    aiBudgetCriticalRatio: parseFloat(
      Deno.env.get("ALERT_AI_BUDGET_CRITICAL") ||
        String(CONFIG.defaultThresholds.aiBudgetCriticalRatio),
    ),
    rowCountDeltaMax: parseInt(
      Deno.env.get("ALERT_ROW_COUNT_DELTA_MAX") ||
        String(CONFIG.defaultThresholds.rowCountDeltaMax),
    ),
    rowCountWindowMinutes: parseInt(
      Deno.env.get("ALERT_ROW_COUNT_WINDOW_MINUTES") ||
        String(CONFIG.defaultThresholds.rowCountWindowMinutes),
    ),
    appealSlaTargetHours: parseFloat(
      Deno.env.get("ALERT_APPEAL_SLA_TARGET_HOURS") ||
        String(CONFIG.defaultThresholds.appealSlaTargetHours),
    ),
    appealSlaCriticalAgeMultiplier: parseFloat(
      Deno.env.get("ALERT_APPEAL_SLA_CRITICAL_MULTIPLIER") ||
        String(CONFIG.defaultThresholds.appealSlaCriticalAgeMultiplier),
    ),
    cohortRetentionMinCohort: parseInt(
      Deno.env.get("ALERT_COHORT_RETENTION_MIN_COHORT") ||
        String(CONFIG.defaultThresholds.cohortRetentionMinCohort),
    ),
    cohortRetentionDropThreshold: parseFloat(
      Deno.env.get("ALERT_COHORT_RETENTION_DROP_THRESHOLD") ||
        String(CONFIG.defaultThresholds.cohortRetentionDropThreshold),
    ),
  };

  // Run all checks in parallel
  const [
    errorRateAlert,
    latencyAlert,
    circuitBreakerAlerts,
    loginSpikeAlert,
    vaultFailuresAlert,
    connectionPoolAlert,
    enrichQueueAlert,
    aiBudgetAlerts,
    rowCountDeltaAlert,
    retentionViolationAlert,
    retentionEnforcerAlert,
    appealSlaBreachAlert,
    cohortRetentionDropAlert,
  ] = await Promise.all([
    checkErrorRate(supabase, thresholds),
    checkLatency(supabase, thresholds),
    checkCircuitBreakers(supabase),
    checkLoginSpike(supabase, thresholds),
    checkVaultFailures(supabase, thresholds),
    checkConnectionPool(supabase, thresholds),
    checkEnrichQueueDepth(supabase, thresholds),
    checkAiBudgets(supabase, thresholds),
    checkRowCountDeltas(supabase, thresholds),
    checkRetentionViolations(supabase),
    checkRetentionEnforcerHealth(supabase),
    checkAppealSlaBreach(supabase, thresholds),
    checkCohortRetentionDrop(supabase, thresholds),
  ]);

  // Collect all triggered alerts
  const alerts: AlertCondition[] = [
    errorRateAlert,
    latencyAlert,
    ...circuitBreakerAlerts,
    loginSpikeAlert,
    vaultFailuresAlert,
    connectionPoolAlert,
    enrichQueueAlert,
    ...aiBudgetAlerts,
    rowCountDeltaAlert,
    retentionViolationAlert,
    retentionEnforcerAlert,
    appealSlaBreachAlert,
    cohortRetentionDropAlert,
  ].filter((a): a is AlertCondition => a !== null);

  logger.info("Alert check complete", {
    total: 14,
    triggered: alerts.length,
  });

  // Send notifications
  const notificationsSent: string[] = [];

  if (alerts.length > 0) {
    const alertsToSend = forceCheck ? alerts : await filterByAlertCooldowns(supabase, alerts);

    if (alertsToSend.length > 0) {
      // Telegram is the estate's working notification lane (t_9d3ab65f):
      // the Slack webhook secret this function used to read was never
      // provisioned in the Vault, and the audited RPC path it went through
      // 400s on its uuid parameter. Slack stays wired (review t_90781543:
      // keep the fan-out in place) and lights up if an operator provisions
      // SLACK_ALERT_WEBHOOK_URL.
      const telegramSent = await sendTelegramAlert(alertsToSend);
      if (telegramSent) notificationsSent.push("telegram");

      const slackWebhook = await getSlackWebhookUrl();
      if (slackWebhook) {
        const slackSent = await sendSlackAlert(slackWebhook, alertsToSend);
        if (slackSent) notificationsSent.push("slack");
      }

      await logAlerts(supabase, alertsToSend);
    }
  }

  const result: AlertResult = {
    checked_at: new Date().toISOString(),
    alerts_triggered: alerts.length,
    alerts,
    notifications_sent: notificationsSent,
  };

  logger.info("Alert check completed", {
    durationMs: Math.round(performance.now() - startTime),
    alertsTriggered: alerts.length,
  });

  return ok(result, ctx);
}

export function createRouteHandlers(
  healthCheck: ReturnType<typeof createHealthHandler>,
) {
  async function handleGet(ctx: HandlerContext): Promise<Response> {
    const url = new URL(ctx.request.url);
    const path = url.pathname;

    if (path.endsWith("/health")) {
      return healthCheck(ctx);
    }

    // GET / — run alert checks (cron compat). The checks read system
    // metrics and can page the ops lane, so they are a service operation.
    // Health stays public above; the external webhooks below keep their own
    // signature checks.
    requireServiceAuth(ctx.request);
    return handleCheckAlerts(ctx as HandlerContext<CheckAlertsRequest>);
  }

  async function handlePost(ctx: HandlerContext): Promise<Response> {
    const url = new URL(ctx.request.url);
    const path = url.pathname;

    if (
      path.endsWith("/webhook/xcode-cloud") ||
      path.endsWith("/webhook/xcodecloud")
    ) {
      return handleXcodeCloudWebhook(ctx);
    }

    if (path.endsWith("/webhook/sentry")) {
      return handleSentryWebhook(ctx);
    }

    // POST / — run alert checks. `force: true` bypasses alert cooldowns, so
    // an anonymous caller could otherwise trigger repeated pages.
    requireServiceAuth(ctx.request);
    return handleCheckAlerts(ctx as HandlerContext<CheckAlertsRequest>);
  }

  return { handleGet, handlePost };
}
