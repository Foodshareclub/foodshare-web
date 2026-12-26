/**
 * Analytics Sync API v1
 *
 * Aggregate-only warehouse export (card t_f970a9f9): syncs the
 * COUNT-only `daily_stats` rollup from Supabase to MotherDuck for
 * growth analysis. Row-level PII sync paths (profiles, listing
 * coordinates) are removed per the aggregate-only ruling recorded on
 * the card 2026-12-22.
 *
 * Routes:
 * - GET  / - Sync status (last sync times, record counts)
 * - GET  /health - Health check
 * - POST /sync - Trigger sync (mode=full|incremental)
 * - GET  /?cron=true - Incremental sync (service-authenticated cron)
 *
 * @module api-v1-analytics
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import { createHealthHandler } from "../_shared/health-handler.ts";
import { CONFIG } from "./lib/config.ts";
import { createRouteHandlers } from "./lib/handlers.ts";
import { syncSchema } from "./lib/schemas.ts";

const healthCheck = createHealthHandler("api-v1-analytics", CONFIG.version);
const { handleGetStatus, handleSync } = createRouteHandlers(healthCheck);

Deno.serve(createAPIHandler({
  service: "api-v1-analytics",
  version: CONFIG.version,
  requireAuth: false, // Public health; service credentials enforced in status/sync handlers
  csrf: false, // Service-to-service / cron function
  rateLimit: {
    limit: 10,
    windowMs: 60000,
    keyBy: "ip",
  },
  routes: {
    GET: {
      handler: handleGetStatus,
    },
    POST: {
      schema: syncSchema,
      handler: handleSync,
    },
  },
}));
