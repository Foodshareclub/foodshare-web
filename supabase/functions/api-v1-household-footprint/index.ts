/**
 * Household footprint API v1
 *
 * Real-time CO2 & water footprint for the caller's household, computed from
 * the household's waste_logs with the same per-category penalty model the
 * food-waste logging uses — broader than any single discard entry: the
 * aggregate over the whole household, surfaced live on every request.
 *
 * Endpoints:
 * - GET /   Household footprint: totals, per-category breakdown, daily series
 *
 * Headers:
 * - Authorization: Bearer *** (required)
 *
 * @module api-v1-household-footprint
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import { SERVICE } from "./lib/config.ts";
import { handleGet } from "./lib/handlers.ts";

Deno.serve(createAPIHandler({
  service: SERVICE,
  version: "1.0.0",
  requireAuth: true,
  csrf: true,
  rateLimit: {
    limit: 60,
    windowMs: 60000,
    keyBy: "user",
  },
  routes: {
    GET: {
      handler: handleGet,
    },
  },
}));
