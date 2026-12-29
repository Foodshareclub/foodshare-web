/**
 * Billing database operations for the subscription webhook: circuit-breaker
 * configuration, service-role client, transaction/user lookup, state
 * transition validation and atomic webhook processing. Extracted verbatim
 * from webhook.ts (t_a614e5d2 split). Importing this module configures the
 * subscription-db circuit, exactly as importing the old god-file did.
 */

import { configureCircuit, withCircuitBreaker } from "../../_shared/circuit-breaker.ts";
import { type Json } from "../../_shared/database.types.ts";
import { logger } from "../../_shared/logger.ts";
import { measureAsync } from "../../_shared/performance.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import { sendCircuitBreakerAlert } from "../../_shared/telegram-alerts.ts";
import type { SubscriptionEvent } from "../../_shared/subscriptions/types.ts";
import { retryWithBackoff } from "./resilience.ts";

// =============================================================================
// Initialize Circuit Breakers
// =============================================================================

configureCircuit("subscription-db", {
  failureThreshold: 5,
  resetTimeoutMs: 30000,
  successThreshold: 2,
  onStateChange: (service, from, to, state) => {
    logger.warn("Circuit breaker state change", {
      service,
      from,
      to,
      failures: state.failures,
      totalFailures: state.totalFailures,
    });

    if (
      to === "open" || to === "half-open" ||
      (to === "closed" && from !== "closed")
    ) {
      sendCircuitBreakerAlert(
        service,
        to as "open" | "half-open" | "closed",
        state.failures,
      ).catch((err) => {
        logger.warn("Failed to send circuit breaker alert", {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  },
});

// =============================================================================
// Supabase Client
// =============================================================================

export const getServiceRoleClient = getSupabaseClient;

// =============================================================================
// Database Operations (with Circuit Breaker & Retry)
// =============================================================================

export async function findUserForTransaction(
  supabase: ReturnType<typeof getServiceRoleClient>,
  appAccountToken: string | undefined,
  originalTransactionId: string,
): Promise<string | null> {
  return await withCircuitBreaker("subscription-db", async () => {
    return await measureAsync("db.find_user", async () => {
      const { data, error } = await supabase.rpc(
        "billing_find_user_for_transaction",
        {
          p_app_account_token: appAccountToken || null,
          p_original_transaction_id: originalTransactionId,
        },
      );

      if (error) {
        logger.error(
          "Failed to find user for transaction",
          new Error(error.message),
        );
        return null;
      }

      return data;
    }, { originalTransactionId });
  });
}

// =============================================================================
// State Transition Validation
// =============================================================================

export async function validateStatusTransition(
  supabase: ReturnType<typeof getServiceRoleClient>,
  originalTransactionId: string,
  platform: string,
  newStatus: string,
  eventType: string,
): Promise<{ valid: boolean; currentStatus: string }> {
  return await withCircuitBreaker("subscription-db", async () => {
    const { data: currentStatus, error: statusError } = await supabase.rpc(
      "billing_get_current_status",
      {
        p_original_transaction_id: originalTransactionId,
        p_platform: platform,
      },
    );

    // The literal "unknown" is the database's own answer for "no prior
    // record" (first-ever subscription) and passes. An RPC error is not
    // that answer: throwing lets the caller's catch log it instead of
    // reporting { valid: true, currentStatus: null } — checked-and-fine
    // when the database actually said nothing.
    if (statusError) {
      throw new Error(
        `Failed to read current subscription status: ${statusError.message}`,
      );
    }

    if (currentStatus === "unknown") {
      return { valid: true, currentStatus };
    }

    const { data: isValid, error: validateError } = await supabase.rpc(
      "billing_validate_status_transition",
      {
        p_current_status: currentStatus,
        p_new_status: newStatus,
        p_event_type: eventType,
      },
    );

    if (validateError) {
      throw new Error(
        `Failed to validate status transition: ${validateError.message}`,
      );
    }

    return { valid: isValid ?? true, currentStatus };
  });
}

// =============================================================================
// Atomic Webhook Processing
// =============================================================================

export interface AtomicProcessResult {
  success: boolean;
  alreadyProcessed: boolean;
  eventId: string | null;
  subscriptionId: string | null;
  error?: string;
}

export async function processWebhookAtomically(
  supabase: ReturnType<typeof getServiceRoleClient>,
  event: SubscriptionEvent,
  userId: string | null,
): Promise<AtomicProcessResult> {
  return await withCircuitBreaker("subscription-db", async () => {
    return await retryWithBackoff(async () => {
      return await measureAsync("db.process_atomic", async () => {
        const sub = event.subscription;

        const { data, error } = await supabase.rpc(
          "billing_process_webhook_atomically",
          {
            p_notification_uuid: event.eventId,
            p_platform: event.platform,
            p_notification_type: event.rawEventType,
            p_subtype: event.rawSubtype || null,
            p_original_transaction_id: sub.originalTransactionId,
            p_signed_payload: event.rawPayload,
            p_decoded_payload: {
              platform: event.platform,
              eventType: event.eventType,
              subscription: sub,
              environment: event.environment,
            } as unknown as Json,
            p_signed_date: event.eventTime.toISOString(),
            p_user_id: userId,
            p_product_id: sub.productId,
            p_bundle_id: sub.bundleId || null,
            p_status: sub.status,
            p_purchase_date: sub.purchaseDate?.toISOString() || null,
            p_original_purchase_date: sub.originalPurchaseDate?.toISOString() ||
              null,
            p_expires_date: sub.expiresDate?.toISOString() || null,
            p_auto_renew_status: sub.autoRenewEnabled ?? null,
            p_auto_renew_product_id: sub.autoRenewProductId || null,
            p_environment: event.environment === "production" ? "Production" : "Sandbox",
            p_app_account_token: sub.appUserId || null,
          },
        );

        if (error) {
          throw new Error(`Atomic processing failed: ${error.message}`);
        }

        // The catalog types this return as `Json`; the shape is set by the
        // SQL function.
        const outcome = data as unknown as {
          success: boolean;
          already_processed: boolean;
          event_id: string | null;
          subscription_id: string | null;
        } | null;

        return {
          success: outcome?.success ?? false,
          alreadyProcessed: outcome?.already_processed ?? false,
          eventId: outcome?.event_id || null,
          subscriptionId: outcome?.subscription_id || null,
        };
      }, { platform: event.platform, eventType: event.eventType });
    }, "processWebhookAtomically");
  });
}
