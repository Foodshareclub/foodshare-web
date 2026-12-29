/**
 * Privacy DSAR API v1 — GDPR Art. 15 intake + export delivery (t_d7ca8c7b).
 *
 * Endpoints:
 * - POST /          Submit a data-subject access request (web_form channel —
 *                   the authenticated session IS the identity proof; the
 *                   request self-verifies and the nightly queue generates the
 *                   Art. 15 export within the 30-day SLA)
 * - GET /           The caller's own DSAR requests + SLA state (self-scoped)
 * - GET /?action=export   The caller's own completed export payload
 *                   (owner-only; 404 while no export exists yet)
 *
 * Identity proofing model (card comment 5307, D2): web_form intake rides the
 * authenticated session (request_dsar_access sets identity_method=
 * authenticated_session); email/admin intake is recorded by an operator
 * through the service lane and verified with verify_dsar_identity() after
 * out-of-band email-ownership confirmation. No export is ever generated for
 * an unverified request — generate_dsar_export refuses it at the DB gate.
 *
 * All table access rides the service client with an explicit profile_id
 * scoping filter — the DSAR tables are service-role-only by RLS/grant shape,
 * and the caller's userId comes from the verified JWT, never the body.
 *
 * Headers:
 * - Authorization: Bearer *** (required)
 *
 * @module api-v1-privacy
 */

import { createAPIHandler } from "../_shared/api-handler.ts";
import { dsarRequestSchema } from "./lib/schemas.ts";
import { SERVICE } from "./lib/config.ts";
import { handleGet, handlePost } from "./lib/handlers.ts";

Deno.serve(createAPIHandler({
  service: SERVICE,
  version: "1.0.0",
  requireAuth: true,
  csrf: true,
  rateLimit: {
    limit: 30,
    windowMs: 60000,
    keyBy: "user",
  },
  routes: {
    GET: {
      handler: handleGet,
    },
    POST: {
      schema: dsarRequestSchema,
      handler: handlePost,
      idempotent: true,
    },
  },
}));
