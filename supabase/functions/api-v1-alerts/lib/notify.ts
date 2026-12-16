/**
 * Alert Notification Functions
 *
 * Delivery fan-out (Telegram lane + dormant Slack lane), alert history log,
 * cooldown filter. Extracted from `api-v1-alerts/index.ts`.
 *
 * Delivery-chain repairs (t_9d3ab65f, review t_90781543 comment 4517):
 * - Alert history and cooldown reads go through the public-schema RPCs
 *   `log_alerts` / `recent_alert_types` (migration 20261216030000), not the
 *   direct `metrics.alerts` table: the prod PostgREST exposure
 *   (PGRST_DB_SCHEMAS) drifted to exclude `metrics`, which re-broke the
 *   cooldown fail-open that 20261015000000 removed. A public-schema RPC keeps
 *   the chain independent of that config.
 * - The Slack secret read moves from `get_secret_audited` (uuid parameter,
 *   name allowlist — `"system"` 400s, `SLACK_WEBHOOK_URL` is not on it, and
 *   no Slack secret was ever provisioned: probed null 2026-12-15) to the
 *   estate's service-role convention, `_shared/vault.ts` `getSecret` with the
 *   `error-tracking.ts` name chain. Telegram is the working lane; Slack stays
 *   wired and lights up if an operator provisions `SLACK_ALERT_WEBHOOK_URL`.
 */

import { ServerError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { CircuitBreakerError, withCircuitBreaker } from "../../_shared/circuit-breaker.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import type { Json } from "../../_shared/database.types.ts";
import { getSecret } from "../../_shared/vault.ts";
import { CONFIG } from "./config.ts";
import { escapeTelegramHtml, sendTelegramMessage } from "./telegram.ts";
import type { AlertCondition } from "./types.ts";

type Supabase = ReturnType<typeof getSupabaseClient>;

export async function sendSlackAlert(
  webhookUrl: string,
  alerts: AlertCondition[],
): Promise<boolean> {
  try {
    const criticalCount = alerts.filter((a) => a.severity === "critical").length;
    const warningCount = alerts.filter((a) => a.severity === "warning").length;

    const color = criticalCount > 0 ? "#dc3545" : "#ffc107";
    const emoji = criticalCount > 0 ? ":rotating_light:" : ":warning:";

    const blocks = [
      {
        type: "header",
        text: {
          type: "plain_text",
          text: `${emoji} Foodshare Alert: ${criticalCount} critical, ${warningCount} warning`,
          emoji: true,
        },
      },
      { type: "divider" },
      ...alerts.map((alert) => ({
        type: "section",
        text: {
          type: "mrkdwn",
          text:
            `*${alert.severity.toUpperCase()}* - ${alert.type}\n${alert.message}\n_Value: ${alert.value} (threshold: ${alert.threshold})_`,
        },
      })),
      {
        type: "context",
        elements: [{
          type: "mrkdwn",
          text: `Timestamp: ${new Date().toISOString()}`,
        }],
      },
    ];

    const response = await withCircuitBreaker(
      "slack-alerts",
      async () => {
        const res = await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ attachments: [{ color, blocks }] }),
        });
        if (!res.ok) {
          throw new ServerError(`Slack webhook HTTP ${res.status}`);
        }
        return res;
      },
      { failureThreshold: 3, resetTimeoutMs: 120_000 },
    );

    return response.ok;
  } catch (error) {
    if (error instanceof CircuitBreakerError) {
      logger.warn("Slack circuit breaker open, skipping alert", {
        retryAfterMs: error.retryAfterMs,
      });
    } else {
      logger.error("Error sending Slack alert", { error });
    }
    return false;
  }
}

/** The record shape `log_alerts` inserts, one entry per alert. */
export function buildAlertRecords(alerts: AlertCondition[]): Json[] {
  return alerts.map((alert) => ({
    alert_type: alert.type,
    severity: alert.severity,
    message: alert.message,
    value: alert.value,
    threshold: alert.threshold,
    // The check functions put JSON-safe values in `details` (counts, rates);
    // the declared `Record<string, unknown>` is wider than the generated
    // `Json` the RPC takes, hence the downcast at this boundary.
    details: (alert.details || {}) as Json,
    created_at: new Date().toISOString(),
  }));
}

export async function logAlerts(
  _supabase: Supabase,
  alerts: AlertCondition[],
): Promise<void> {
  // The service client, not the request's. Writing alert history is an
  // administrative action, and `metrics.alerts` has RLS on with no policies, so
  // a user-scoped client is denied -- which would put this back where it was,
  // logging an error and keeping nothing. The parameter stays because the
  // signature is shared with the other alert helpers, and a request-scoped
  // client reaching for an admin table is the mistake this makes explicit.
  const supabase = getSupabaseClient();
  try {
    // Via the `log_alerts` RPC, not `.schema("metrics").from("alerts")`:
    // the prod PostgREST exposure drifted to public,storage,graphql_public
    // (PGRST106 on metrics), which failed this write and the cooldown read
    // alike. The RPC lives in public, so the history write survives any
    // future schema-exposure drift. The RPC's CHECKs are the code's closed
    // sets; a rejected record fails the whole batch atomically.
    const { error } = await supabase.rpc("log_alerts", {
      records: buildAlertRecords(alerts),
    });
    if (error) {
      logger.error("Failed to log alerts", { error: error.message });
    }
  } catch (error) {
    logger.error("Error logging alerts", { error });
  }
}

/** Pure cooldown filter: drop alerts whose type appears in `recentTypes`. */
export function applyCooldownAlertFilter(
  alerts: AlertCondition[],
  recentTypes: Set<string>,
): AlertCondition[] {
  return alerts.filter((alert) => !recentTypes.has(alert.type));
}

export async function filterByAlertCooldowns(
  _supabase: Supabase,
  alerts: AlertCondition[],
): Promise<AlertCondition[]> {
  // Service client, for the same reason as `logAlerts`: `metrics.alerts` is
  // RLS-protected and service-role-only.
  const supabase = getSupabaseClient();
  try {
    const cooldownTime = new Date(
      Date.now() - CONFIG.alertCooldownMinutes * 60 * 1000,
    ).toISOString();

    const alertTypes = [...new Set(alerts.map((a) => a.type))];

    // The query that made this function a no-op until
    // `20261015000000_metrics_alerts.sql`: a failing read returns the alerts
    // unchanged, so the function read as though it deduplicated while
    // deduplicating nothing. It ran through the `recent_alert_types` RPC
    // after t_9d3ab65f for the same reason `logAlerts` did: the prod
    // PostgREST exposure excludes `metrics`, and a direct table read would
    // fail open again on PGRST106.
    const { data, error } = await supabase.rpc("recent_alert_types", {
      alert_types: alertTypes,
      since: cooldownTime,
    });

    if (error || !data) return alerts;

    return applyCooldownAlertFilter(alerts, new Set(data));
  } catch {
    return alerts;
  }
}

/**
 * The estate's Slack webhook secret chain — the same names
 * `_shared/error-tracking.ts` reads, and the names already in
 * `VAULT_PRELOAD_NAMES`. The old `SLACK_WEBHOOK_URL` name this function used
 * against `get_secret_audited` was never provisioned in the estate Vault
 * (probed null, 2026-12-15) and is retired with it.
 */
export async function getSlackWebhookUrl(): Promise<string | null> {
  const url = (await getSecret("SLACK_ALERT_WEBHOOK_URL")) ||
    (await getSecret("ERROR_ALERT_WEBHOOK_URL"));
  return url ?? null;
}

/** Pure Telegram HTML body for an alert batch (escapeTelegramHtml on all text). */
export function formatTelegramAlert(alerts: AlertCondition[]): string {
  const criticalCount = alerts.filter((a) => a.severity === "critical").length;
  const warningCount = alerts.filter((a) => a.severity === "warning").length;
  const emoji = criticalCount > 0 ? "🚨" : "⚠️";

  return [
    `${emoji} Foodshare Alert: ${criticalCount} critical, ${warningCount} warning`,
    "",
    ...alerts.map((alert) =>
      `<b>${escapeTelegramHtml(alert.severity.toUpperCase())}</b> — ${
        escapeTelegramHtml(alert.type)
      }\n` +
      `${escapeTelegramHtml(alert.message)}\n` +
      `Value: ${alert.value} (threshold: ${alert.threshold})`
    ),
    "",
    `Timestamp: ${new Date().toISOString()}`,
  ].join("\n");
}

/**
 * The working notification lane. Telegram credentials are provisioned in the
 * estate Vault (probed 2026-12-15: bot token + chat id present), the same
 * lane the Sentry/Xcode webhooks and the estate monitors deliver through.
 */
export async function sendTelegramAlert(
  alerts: AlertCondition[],
): Promise<boolean> {
  return sendTelegramMessage(formatTelegramAlert(alerts));
}
