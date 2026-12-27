/**
 * Alerts API Edge Function (api-v1-alerts)
 *
 * Monitors system health and triggers alerts when thresholds are breached.
 * Trigger: the pg_cron job `api-v1-alerts-check`, every 5 minutes
 * (migration 20261216030000), POSTing here with the service credential.
 *
 * Monitored Conditions:
 * - Error rate > 5% in 5 minutes
 * - P95 latency > 2 seconds
 * - Circuit breaker opens
 * - Failed login spike (>10x normal)
 * - Vault access failures
 * - Database connection pool exhaustion (>80% utilization)
 * - Enrich queue pending depth (>100; listing cover upgrade backlog)
 * - Row-count delta anomaly (|delta| > 250 per 15m on core tables;
 *   suppressed during recorded deploy windows — t_45aadfc3)
 *
 * Notification Channels:
 * - Telegram (the estate's working lane; credentials provisioned in Vault)
 * - Slack webhook (dormant until an operator provisions SLACK_ALERT_WEBHOOK_URL)
 * - Database alert log (metrics.alerts via the log_alerts RPC)
 *
 * Routes:
 * GET  /                      - Run alert checks (cron compat)
 * POST /                      - Run alert checks { "force": true } to bypass cooldowns
 * POST /webhook/sentry        - Sentry → Telegram forwarding (+ GitHub issues)
 * POST /webhook/xcode-cloud   - Xcode Cloud (terminal build states only) → Telegram
 * GET  /health                - Health check
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import { createHealthHandler } from "../_shared/health-handler.ts";
import { CONFIG } from "./lib/config.ts";
import { createRouteHandlers } from "./lib/handlers.ts";

const healthCheck = createHealthHandler("api-v1-alerts", CONFIG.version);
const { handleGet, handlePost } = createRouteHandlers(healthCheck);

Deno.serve(createAPIHandler({
  service: "api-v1-alerts",
  version: CONFIG.version,
  requireAuth: false, // Cron job + webhooks - service-level
  csrf: false, // Sentry webhook posts from external
  // Signature verification must run over the exact bytes on the wire; the
  // parsed body re-serializes with different whitespace/key order (see
  // lib/webhooks/sentry-verification.ts).
  captureRawBody: true,
  rateLimit: {
    limit: 30,
    windowMs: 60_000,
    keyBy: "ip",
  },
  routes: {
    POST: {
      handler: handlePost,
    },
    GET: {
      handler: handleGet,
    },
  },
}));
