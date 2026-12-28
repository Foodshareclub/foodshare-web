/**
 * Webhook request orchestration (handleWebhook). The monolith's handler body
 * verbatim apart from two extractions: platform detection now calls
 * detectPlatform() and signature verification calls verifyWebhookRequest()
 * (t_a614e5d2 split — behaviour-preserving).
 */

import { getCorsHeaders } from "../../_shared/cors.ts";
import { AppError } from "../../_shared/errors.ts";
import { trackError } from "../../_shared/error-tracking.ts";
import { logger } from "../../_shared/logger.ts";
import { measureAsync, PerformanceTimer } from "../../_shared/performance.ts";
import { getClientIp } from "../../_shared/request-ip.ts";
import { buildErrorResponse, buildSuccessResponse } from "../../_shared/response-adapter.ts";
import type { SubscriptionEvent } from "../../_shared/subscriptions/types.ts";
import { shouldUpdateSubscription } from "../../_shared/subscriptions/types.ts";
import {
  type AtomicProcessResult,
  findUserForTransaction,
  getServiceRoleClient,
  processWebhookAtomically,
  validateStatusTransition,
} from "./db.ts";
import { detectPlatform } from "./detect.ts";
import { checkDedup, checkRateLimit } from "./guards.ts";
import {
  checkErrorRateAndAlert,
  metrics,
  trackRevenueEvent,
  updateLatencyMetrics,
} from "./metrics.ts";
import { validateEventFields } from "./validation.ts";
import { verifyWebhookRequest } from "./verification.ts";

/**
 * @param rawBody The exact request bytes. Pass it whenever the request body
 *   has already been read (the API handler factory parses POST bodies before
 *   the route runs); signatures are verified over these bytes.
 */
export async function handleWebhook(req: Request, rawBody?: string): Promise<Response> {
  const corsHeaders = getCorsHeaders(req);
  const timer = new PerformanceTimer("webhook_request");
  const requestId = crypto.randomUUID();
  const clientIp = getClientIp(req) ?? "unknown";

  metrics.requestsTotal++;

  // Rate limiting
  if (!checkRateLimit(clientIp)) {
    metrics.requestsRateLimited++;
    logger.warn("Rate limit exceeded", { clientIp, requestId });
    return new Response(JSON.stringify({ error: "rate_limit_exceeded" }), {
      status: 429,
      headers: {
        ...corsHeaders,
        "Content-Type": "application/json",
        "Retry-After": "60",
      },
    });
  }

  const body = rawBody ?? (req.bodyUsed ? "" : await req.text());

  if (!body) {
    metrics.requestsError++;
    return buildErrorResponse(
      new AppError("Empty request body", "INVALID_REQUEST", 400),
      corsHeaders,
    );
  }

  // Detect platform
  const detection = detectPlatform(req, body);

  if (!detection) {
    metrics.requestsError++;
    logger.warn("Unable to detect webhook platform", {
      requestId,
      contentType: req.headers.get("content-type"),
      hasStripeSignature: !!req.headers.get("stripe-signature"),
      bodyPreview: body.substring(0, 100),
    });
    return buildErrorResponse(
      new AppError(
        "Unable to detect webhook platform",
        "UNKNOWN_PLATFORM",
        400,
      ),
      corsHeaders,
    );
  }

  const { handler, platform } = detection;

  logger.info(`Processing ${platform} webhook`, {
    requestId,
    platform,
    clientIp,
    contentLength: body.length,
  });

  // Verify webhook authenticity
  const verificationFailure = await verifyWebhookRequest(
    handler,
    req,
    body,
    platform,
    requestId,
    corsHeaders,
  );
  if (verificationFailure) {
    return verificationFailure;
  }

  // Parse the event
  let event: SubscriptionEvent;
  try {
    event = await measureAsync(
      "webhook.parse",
      () => handler.parseEvent(req, body),
      { platform },
    );
  } catch (error) {
    metrics.requestsError++;
    metrics.byPlatform[platform].error++;
    checkErrorRateAndAlert();
    const err = error instanceof Error ? error : new Error(String(error));
    trackError(err, { platform, operation: "parse_event", requestId });
    logger.error(`Failed to parse ${platform} event`, err);
    return buildSuccessResponse(
      { received: true, error: "parse_failed" },
      corsHeaders,
    );
  }

  // Check deduplication
  if (!checkDedup(event.eventId)) {
    metrics.requestsDuplicate++;
    logger.info("Duplicate event detected (in-memory)", {
      requestId,
      eventId: event.eventId,
      platform,
    });
    return buildSuccessResponse(
      { received: true, already_processed: true, source: "cache" },
      corsHeaders,
    );
  }

  logger.info("Parsed subscription event", {
    requestId,
    eventId: event.eventId,
    platform: event.platform,
    eventType: event.eventType,
    rawEventType: event.rawEventType,
    productId: event.subscription.productId,
    status: event.subscription.status,
    environment: event.environment,
  });

  const supabase = getServiceRoleClient();

  // Step 1: Validate required fields
  const validation = validateEventFields(event);
  if (!validation.valid) {
    metrics.requestsError++;
    metrics.byPlatform[platform].error++;
    logger.warn("Event failed field validation", {
      requestId,
      eventId: event.eventId,
      errors: validation.errors,
    });
    return buildSuccessResponse(
      {
        received: true,
        error: "validation_failed",
        details: validation.errors,
      },
      corsHeaders,
    );
  }

  // Step 2: Check if we should update subscription
  if (!shouldUpdateSubscription(event.eventType)) {
    logger.info("Event does not require subscription update", {
      requestId,
      eventId: event.eventId,
      eventType: event.eventType,
    });

    try {
      const result = await processWebhookAtomically(supabase, event, null);
      if (result.alreadyProcessed) {
        metrics.requestsDuplicate++;
        return buildSuccessResponse(
          { received: true, already_processed: true, source: "database" },
          corsHeaders,
        );
      }
    } catch (error) {
      logger.warn("Failed to record non-actionable event", {
        error: error instanceof Error ? error.message : String(error),
      });
    }

    metrics.requestsSuccess++;
    metrics.byPlatform[platform].success++;
    const durationMs = timer.end({ platform, action: "none" });
    updateLatencyMetrics(durationMs);
    metrics.lastProcessedAt = new Date().toISOString();

    return buildSuccessResponse(
      { received: true, processed: true, action: "none" },
      corsHeaders,
    );
  }

  // Step 3: Find user for transaction
  const userId = await findUserForTransaction(
    supabase,
    event.subscription.appUserId,
    event.subscription.originalTransactionId,
  );

  // Step 4: Validate state transition
  if (userId) {
    try {
      const transitionCheck = await validateStatusTransition(
        supabase,
        event.subscription.originalTransactionId,
        event.platform,
        event.subscription.status,
        event.eventType,
      );

      if (!transitionCheck.valid) {
        logger.warn("Invalid status transition detected", {
          requestId,
          eventId: event.eventId,
          currentStatus: transitionCheck.currentStatus,
          newStatus: event.subscription.status,
          eventType: event.eventType,
        });
      }
    } catch (error) {
      logger.warn("Failed to validate status transition", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // Step 5: Atomic processing
  let result: AtomicProcessResult;
  try {
    result = await processWebhookAtomically(supabase, event, userId);
  } catch (error) {
    metrics.requestsError++;
    metrics.byPlatform[platform].error++;
    checkErrorRateAndAlert();
    const err = error instanceof Error ? error : new Error(String(error));
    trackError(err, {
      platform,
      operation: "process_webhook_atomically",
      requestId,
      eventId: event.eventId,
      userId,
    });
    logger.error("Atomic webhook processing failed", err);

    return buildSuccessResponse(
      { received: true, error: "processing_failed", dlq: true },
      corsHeaders,
    );
  }

  // Step 6: Handle results
  if (result.alreadyProcessed) {
    metrics.requestsDuplicate++;
    logger.info("Event already processed (database)", {
      requestId,
      eventId: event.eventId,
    });
    return buildSuccessResponse(
      { received: true, already_processed: true, source: "database" },
      corsHeaders,
    );
  }

  if (!userId) {
    logger.warn("No user found for transaction", {
      requestId,
      eventId: event.eventId,
      originalTransactionId: event.subscription.originalTransactionId,
      appUserId: event.subscription.appUserId,
    });

    metrics.requestsSuccess++;
    metrics.byPlatform[platform].success++;
    metrics.byPlatform[platform].lastEventAt = new Date().toISOString();
    trackRevenueEvent(event.eventType, event);
    const durationMs = timer.end({ platform, action: "user_not_found" });
    updateLatencyMetrics(durationMs);
    metrics.lastProcessedAt = new Date().toISOString();

    return buildSuccessResponse(
      { received: true, processed: true, user_found: false },
      corsHeaders,
    );
  }

  // Success path
  const durationMs = timer.end({
    platform,
    eventType: event.eventType,
    userId,
    subscriptionId: result.subscriptionId,
  });
  updateLatencyMetrics(durationMs);

  metrics.requestsSuccess++;
  metrics.byPlatform[platform].success++;
  metrics.byPlatform[platform].lastEventAt = new Date().toISOString();
  metrics.lastProcessedAt = new Date().toISOString();

  trackRevenueEvent(event.eventType, event);

  logger.info("Successfully processed subscription event", {
    requestId,
    eventId: event.eventId,
    platform: event.platform,
    eventType: event.eventType,
    userId,
    subscriptionId: result.subscriptionId,
    status: event.subscription.status,
    durationMs,
  });

  return buildSuccessResponse(
    {
      received: true,
      processed: true,
      platform: event.platform,
      status: event.subscription.status,
      subscription_id: result.subscriptionId,
    },
    corsHeaders,
  );
}
