/**
 * Consent API v1
 *
 * Cookie/analytics consent receipts + withdrawal (card t_1d8ea7b9).
 * Build-vs-buy CMP decision: BUILD (docs/CONSENT_CMP_BUILD_VS_BUY_2026-12-22.md).
 *
 * Routes:
 * - GET  /health          Health check (public)
 * - GET  /current         Current consent state for the subject (userId or visitor_id query)
 * - POST /record          Record a consent decision -> returns receipt_id
 * - POST /withdraw        Withdraw consent (stamps withdrawn_at on latest active row)
 *
 * Auth: anonymous visitors may record/withdraw via a client-generated
 * visitor_id (pre-login consent is the common case on web); authenticated
 * subjects are keyed by userId. Writes go through the service-role client —
 * consent_receipts is not client-writable (RLS, service_role only).
 *
 * @module api-v1-consent
 * @version 1.0.0
 */

import { createAPIHandler, type HandlerContext } from "../_shared/api-handler.ts";
import { createHealthHandler } from "../_shared/health-handler.ts";
import { postBodySchema, querySchema } from "./lib/schemas.ts";
import { handleCurrent, handleRecord, handleWithdraw } from "./lib/handlers.ts";

const VERSION = "1.0.0";
const healthCheck = createHealthHandler("api-v1-consent", VERSION);

/**
 * POST dispatch: /record vs /withdraw by path suffix. One route schema
 * (the union of both body shapes) validates first; the discriminated parse
 * happens here so the handler sees the exact shape it needs.
 */
async function handleRecordOrWithdraw(ctx: HandlerContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  if (url.pathname.endsWith("/withdraw")) return handleWithdraw(ctx);
  return handleRecord(ctx);
}

Deno.serve(createAPIHandler({
  service: "api-v1-consent",
  version: VERSION,
  requireAuth: false, // consent must be recordable pre-login (anonymous web visitors)
  csrf: true,
  rateLimit: {
    limit: 60,
    windowMs: 60000,
    keyBy: "ip",
  },
  routes: {
    GET: {
      querySchema,
      handler: (ctx: HandlerContext) => {
        const url = new URL(ctx.request.url);
        if (url.pathname.endsWith("/health")) return healthCheck(ctx);
        return handleCurrent(ctx);
      },
      requireAuth: false,
    },
    POST: {
      schema: postBodySchema,
      handler: handleRecordOrWithdraw,
      requireAuth: false,
    },
  },
}));
