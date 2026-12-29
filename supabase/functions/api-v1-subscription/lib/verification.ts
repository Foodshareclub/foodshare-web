/**
 * Webhook signature verification (extracted from webhook.ts, t_a614e5d2 —
 * behaviour-preserving; the verify block moved verbatim).
 *
 * The platform-specific signature checks live in ../handlers/*.ts and are
 * untouched. This module owns the accept/reject decision: the measureAsync
 * wrapper, the error and invalid-signature responses, and the metrics they
 * record. Returns the response to send when verification did not pass;
 * null means verified and processing continues.
 */

import { buildSuccessResponse } from "../../_shared/response-adapter.ts";
import { trackError } from "../../_shared/error-tracking.ts";
import { logger } from "../../_shared/logger.ts";
import { measureAsync } from "../../_shared/performance.ts";
import type { PlatformHandler, SubscriptionPlatform } from "../../_shared/subscriptions/types.ts";
import { checkErrorRateAndAlert, metrics } from "./metrics.ts";

export async function verifyWebhookRequest(
  handler: PlatformHandler,
  req: Request,
  body: string,
  platform: SubscriptionPlatform,
  requestId: string,
  corsHeaders: Record<string, string>,
): Promise<Response | null> {
  let isValid: boolean;
  try {
    isValid = await measureAsync(
      "webhook.verify",
      () => handler.verifyWebhook(req, body),
      { platform },
    );
  } catch (error) {
    metrics.requestsError++;
    metrics.byPlatform[platform].error++;
    checkErrorRateAndAlert();
    const err = error instanceof Error ? error : new Error(String(error));
    trackError(err, { platform, operation: "verify_webhook", requestId });
    logger.error(`${platform} webhook verification error`, err);
    return buildSuccessResponse(
      { received: true, error: "verification_error" },
      corsHeaders,
    );
  }

  if (!isValid) {
    metrics.requestsError++;
    metrics.byPlatform[platform].error++;
    checkErrorRateAndAlert();
    logger.warn(`${platform} webhook verification failed`, { requestId });
    return buildSuccessResponse(
      { received: true, error: "verification_failed" },
      corsHeaders,
    );
  }

  return null;
}
