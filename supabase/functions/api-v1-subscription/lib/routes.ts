/**
 * Route dispatch for the unified subscription API: service metadata,
 * health handler, and the GET/POST route handlers. Extracted verbatim
 * from index.ts (t_fc851fd8 split — moved bytes unchanged; `export` added
 * for index.ts consumption).
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { createHealthHandler } from "../../_shared/health-handler.ts";
import { ForbiddenError } from "../../_shared/errors.ts";
import { verifyServiceAuth as verifyCronAuth } from "../../_shared/service-auth.ts";
import { getWebhookHealthData, getWebhookMetricsData, handleWebhook } from "../webhook.ts";
import {
  handleCheckSubscription,
  handleSyncSubscription,
  type SyncSubscriptionBody,
} from "./sync.ts";
import { runCronTasks } from "./cron.ts";

// =============================================================================
// Configuration
// =============================================================================

export const VERSION = "1.0.0";
const healthCheck = createHealthHandler("api-v1-subscription", VERSION, {
  extra: () => getWebhookHealthData(new Request("http://localhost")),
});

// =============================================================================
// Route Handlers
// =============================================================================

export async function handleGet(ctx: HandlerContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const path = url.pathname;

  // GET /health
  if (path.endsWith("/health")) {
    return healthCheck(ctx);
  }

  // GET /webhook/metrics — webhook metrics (service auth)
  if (path.includes("/webhook/metrics")) {
    if (!verifyCronAuth(ctx.request)) {
      throw new ForbiddenError("Service authentication required");
    }
    return ok({
      service: "api-v1-subscription",
      version: VERSION,
      timestamp: new Date().toISOString(),
      ...getWebhookMetricsData(),
    }, ctx);
  }

  // GET /cron — trigger cron tasks (for cron triggers)
  if (path.endsWith("/cron")) {
    return runCronTasks(ctx);
  }

  // GET / — check subscription status (requires auth)
  return handleCheckSubscription(ctx);
}

export async function handlePost(ctx: HandlerContext): Promise<Response> {
  const url = new URL(ctx.request.url);
  const path = url.pathname;

  // POST /webhook — platform webhook handler (Apple/Google/Stripe)
  if (path.includes("/webhook")) {
    return handleWebhook(ctx.request, ctx.rawBody);
  }

  // POST /cron — run cron tasks (cron auth)
  if (path.endsWith("/cron")) {
    return runCronTasks(ctx);
  }

  // POST /sync — sync subscription (JWT auth, validated body)
  return handleSyncSubscription(ctx as HandlerContext<SyncSubscriptionBody>);
}
