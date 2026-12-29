/**
 * Donor impact API v1
 *
 * Per-donor impact summary — meals rescued, CO2e avoided, and food saved from
 * waste — computed from the caller's arranged shares (claims). The estimate
 * uses the platform's canonical per-item convention (the factors the baseline
 * profile RPC has always used), and every response carries the methodology,
 * its assumptions and caveats, and an explicit not-medical-claim flag.
 *
 * Endpoints:
 * - GET /   Caller's own donor impact summary (self-scoped; no profile_id)
 *
 * Headers:
 * - Authorization: Bearer *** (required)
 *
 * @module api-v1-donor-impact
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
