/**
 * Unified Subscription API v1
 *
 * Consolidates sync-subscription + subscription-cron into a single API.
 *
 * Routes:
 * - GET  /             - Check current subscription status (JWT auth)
 * - POST /sync         - Sync subscription after purchase (JWT auth)
 * - POST /webhook      - Platform webhook (Apple/Google/Stripe, signature-verified)
 * - POST /cron         - Run cron tasks: DLQ, metrics, cleanup, health report (cron auth)
 * - GET  /cron         - Run cron tasks (GET compat for cron triggers)
 * - GET  /health       - Health check (no auth)
 * - GET  /webhook/metrics - Webhook metrics (service auth)
 *
 * Module layout (t_fc851fd8 split — behaviour-preserving; the Deno.serve
 * wiring below is unchanged):
 * - lib/routes.ts  route dispatch (handleGet/handlePost) + service metadata
 * - lib/sync.ts    sync + status handlers (entitlement reconciliation)
 * - lib/cron.ts    cron tasks + orchestrator
 * @module api-v1-subscription
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import { handleGet, handlePost, VERSION } from "./lib/routes.ts";

// =============================================================================
// Export Handler
// =============================================================================

Deno.serve(createAPIHandler({
  service: "api-v1-subscription",
  version: VERSION,
  requireAuth: false, // Auth handled per-route (JWT for sync/status, cron auth for cron)
  csrf: false, // Mobile clients + cron
  // The factory parses (and so consumes) the POST body before the route
  // runs. Platform webhooks verify signatures over the exact bytes, so keep
  // a raw copy for handleWebhook.
  captureRawBody: true,
  rateLimit: {
    limit: 30,
    windowMs: 60000,
    keyBy: "ip",
  },
  routes: {
    GET: {
      handler: handleGet,
    },
    POST: {
      handler: handlePost,
    },
  },
}));
