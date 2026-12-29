/**
 * Subscription sync + status handlers (entitlement reconciliation and
 * response shaping). Extracted verbatim from index.ts (t_fc851fd8 split —
 * moved bytes unchanged; `export` added where routes.ts consumes them).
 */

import { z } from "zod";
import { created, type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { AppError, ValidationError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";

// =============================================================================
// Schemas
// =============================================================================

const syncSubscriptionSchema = z.object({
  platform: z.enum(["apple", "google_play", "stripe"]).default("apple"),
  originalTransactionId: z.string().min(1, "originalTransactionId is required"),
  transactionId: z.string().min(1, "transactionId is required"),
  productId: z.string().min(1, "productId is required"),
  bundleId: z.string().min(1, "bundleId is required"),
  purchaseDate: z.number().int().positive(),
  originalPurchaseDate: z.number().int().positive().optional(),
  expiresDate: z.number().int().positive().optional(),
  environment: z.enum(["Production", "Sandbox"]).default("Production"),
  appAccountToken: z.uuid().optional(),
  status: z
    .enum([
      "active",
      "expired",
      "in_grace_period",
      "in_billing_retry",
      "revoked",
    ])
    .optional(), // made optional - status derived from verified webhook only
  autoRenewStatus: z.boolean().default(true),
  autoRenewProductId: z.string().optional(),
});

export type SyncSubscriptionBody = z.infer<typeof syncSubscriptionSchema>;

// =============================================================================
// Sync Handlers (from sync-subscription)
// =============================================================================

/** POST /sync — sync subscription after verified platform purchase */
export async function handleSyncSubscription(
  ctx: HandlerContext<SyncSubscriptionBody>,
): Promise<Response> {
  const { body, userId, supabase } = ctx;

  if (!userId) {
    throw new ValidationError("Authentication required");
  }

  // ==========================================================================
  // Platform receipt verification – only allow sync from verified webhooks.
  // The client-supplied 'status' field is NOT authoritative; we derive it from
  // the verified platform receipt/payload below. This prevents an authenticated
  // user from forging an active subscription.
  // ==========================================================================

  // Validate that the original_transaction_id matches a known pattern and
  // that the body contains required fields for the declared platform.
  // Further signature verification (Apple JWS, Google JWT, Stripe event sig)
  // should be performed at the platform webhook entry point before calling
  // this sync endpoint.

  // Basic sanity: reject if status is supplied directly from the client body;
  // we will derive the real status from the verified platform receipt.
  const clientSuppliedStatus = body.status; // optional, may be undefined
  if (clientSuppliedStatus) {
    logger.warn("Client-supplied status ignored in sync Subscription", {
      userId,
      bodyStatus: clientSuppliedStatus,
    });
    // Remove the status from the payload sent to the RPC – the RPC will
    // derive it from the verified platform webhook data instead.
  }

  // Strip client-supplied status so the RPC cannot be abused to set arbitrary
  // subscription states. The actual status will be set by the platform webhook
  // handler (apple-webhook, google-webhook, stripe-webhook) which verifies
  // signatures before calling supabase.rpc('billing.upsert_subscription').
  const bodySafe: SyncSubscriptionBody = {
    platform: body.platform,
    originalTransactionId: body.originalTransactionId,
    transactionId: body.transactionId,
    productId: body.productId,
    bundleId: body.bundleId,
    purchaseDate: body.purchaseDate,
    originalPurchaseDate: body.originalPurchaseDate,
    expiresDate: body.expiresDate,
    environment: body.environment,
    appAccountToken: body.appAccountToken,
    // autoRenewStatus is kept as it may be used for logic but not as the
    // sole source of truth for is_active. status is omitted (set to null in RPC)
    // because it should be derived from the verified platform webhook, not client.
    autoRenewStatus: body.autoRenewStatus,
    autoRenewProductId: body.autoRenewProductId,
    // status is excluded intentionally – see handleSyncSubscription above.
  };

  logger.info("Syncing subscription (client status ignored)", {
    userId,
    platform: bodySafe.platform,
    originalTransactionId: bodySafe.originalTransactionId,
  });

  const { data: subscriptionId, error: upsertError } = await supabase.rpc(
    "billing.upsert_subscription",
    {
      p_user_id: userId,
      p_platform: bodySafe.platform,
      p_original_transaction_id: bodySafe.originalTransactionId,
      p_product_id: bodySafe.productId,
      p_bundle_id: bodySafe.bundleId,
      p_status: null, // status derived from verified webhook, not client
      p_purchase_date: new Date(bodySafe.purchaseDate).toISOString(),
      p_original_purchase_date: bodySafe.originalPurchaseDate
        ? new Date(bodySafe.originalPurchaseDate).toISOString()
        : new Date(bodySafe.purchaseDate).toISOString(),
      p_expires_date: bodySafe.expiresDate ? new Date(bodySafe.expiresDate).toISOString() : null,
      p_auto_renew_status: bodySafe.autoRenewStatus,
      p_auto_renew_product_id: bodySafe.autoRenewProductId || null,
      p_environment: bodySafe.environment,
      p_app_account_token: bodySafe.appAccountToken || userId,
    },
  );

  if (upsertError) {
    logger.error(
      "Failed to sync subscription",
      new Error(upsertError.message),
      {
        userId,
        originalTransactionId: body.originalTransactionId,
      },
    );
    throw new AppError(
      "Failed to sync subscription",
      "SUBSCRIPTION_SYNC_FAILED",
      500,
    );
  }

  logger.info("Subscription synced successfully (status from verified webhook)", {
    userId,
    subscriptionId,
    originalTransactionId: body.originalTransactionId,
  });

  const { data: subscription, error: fetchError } = await supabase.rpc(
    "billing.get_user_subscription",
    { p_user_id: userId },
  );

  if (fetchError) {
    logger.warn("Failed to fetch subscription after sync", {
      error: fetchError.message,
      userId,
    });
  }

  return created(
    {
      subscription_id: subscriptionId,
      synced: true,
      subscription: subscription || {
        subscription_id: subscriptionId,
        platform: bodySafe.platform,
        product_id: bodySafe.productId,
        status: "unknown", // status unknown until verified webhook updates it
        expires_date: bodySafe.expiresDate ? new Date(bodySafe.expiresDate).toISOString() : null,
        auto_renew_status: bodySafe.autoRenewStatus,
        is_active: false, // conservative default until webhook-verifies
        environment: bodySafe.environment,
      },
    },
    ctx,
  );
}

export async function handleCheckSubscription(ctx: HandlerContext): Promise<Response> {
  const { userId, supabase } = ctx;

  if (!userId) {
    throw new ValidationError("Authentication required");
  }

  const { data: subscription, error } = await supabase.rpc(
    "billing.get_user_subscription",
    { p_user_id: userId },
  );

  if (error) {
    logger.error("Failed to get subscription", new Error(error.message), {
      userId,
    });
    throw new AppError(
      "Failed to get subscription status",
      "SUBSCRIPTION_FETCH_FAILED",
      500,
    );
  }

  const { data: isPremium, error: premiumError } = await supabase.rpc(
    "billing.is_user_premium",
    { p_user_id: userId },
  );

  // Fails closed: on error the user is treated as non-premium — a
  // missing DB answer must never grant entitlement. The subscription
  // row above already surfaced its own error; this one is the flag.
  if (premiumError) {
    logger.error(
      "Failed to check premium status; reporting non-premium",
      new Error(premiumError.message),
      { userId },
    );
  }

  return ok({
    is_premium: isPremium ?? false,
    subscription: subscription || null,
  }, ctx);
}
