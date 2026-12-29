/**
 * Webhook request counters, latency percentiles, revenue-event tracking and
 * error-rate alerting. State extracted verbatim from webhook.ts (t_a614e5d2
 * split); the singleton object identity is unchanged — every former consumer
 * now imports the same module-level instance.
 */

import { logger } from "../../_shared/logger.ts";
import { sendErrorRateAlert, sendSubscriptionAlert } from "../../_shared/telegram-alerts.ts";
import type {
  SubscriptionEvent,
  SubscriptionEventType,
  SubscriptionPlatform,
} from "../../_shared/subscriptions/types.ts";
import { REVENUE_CRITICAL_EVENTS } from "./config.ts";

// =============================================================================
// Metrics & State
// =============================================================================

interface WebhookMetrics {
  requestsTotal: number;
  requestsSuccess: number;
  requestsError: number;
  requestsDuplicate: number;
  requestsRateLimited: number;
  byPlatform: Record<
    SubscriptionPlatform,
    { success: number; error: number; lastEventAt: string | null }
  >;
  avgLatencyMs: number;
  p95LatencyMs: number;
  lastProcessedAt: string | null;
  revenueEvents: {
    subscriptions: number;
    renewals: number;
    cancellations: number;
    refunds: number;
    billingIssues: number;
    graceRecoveries: number;
  };
  dlqAdded: number;
}

export const metrics: WebhookMetrics = {
  requestsTotal: 0,
  requestsSuccess: 0,
  requestsError: 0,
  requestsDuplicate: 0,
  requestsRateLimited: 0,
  byPlatform: {
    apple: { success: 0, error: 0, lastEventAt: null },
    google_play: { success: 0, error: 0, lastEventAt: null },
    stripe: { success: 0, error: 0, lastEventAt: null },
  },
  avgLatencyMs: 0,
  p95LatencyMs: 0,
  lastProcessedAt: null,
  revenueEvents: {
    subscriptions: 0,
    renewals: 0,
    cancellations: 0,
    refunds: 0,
    billingIssues: 0,
    graceRecoveries: 0,
  },
  dlqAdded: 0,
};

const latencyBuffer: number[] = [];
const LATENCY_BUFFER_SIZE = 100;

export function updateLatencyMetrics(latencyMs: number): void {
  latencyBuffer.push(latencyMs);
  if (latencyBuffer.length > LATENCY_BUFFER_SIZE) {
    latencyBuffer.shift();
  }

  metrics.avgLatencyMs = Math.round(
    latencyBuffer.reduce((a, b) => a + b, 0) / latencyBuffer.length,
  );

  if (latencyBuffer.length >= 20) {
    const sorted = [...latencyBuffer].sort((a, b) => a - b);
    const p95Index = Math.floor(sorted.length * 0.95);
    metrics.p95LatencyMs = sorted[p95Index];
  }
}

export async function trackRevenueEvent(
  eventType: SubscriptionEventType,
  event?: SubscriptionEvent,
): Promise<void> {
  switch (eventType) {
    case "subscription_created":
      metrics.revenueEvents.subscriptions++;
      break;
    case "subscription_renewed":
      metrics.revenueEvents.renewals++;
      break;
    case "subscription_canceled":
    case "subscription_expired":
      metrics.revenueEvents.cancellations++;
      break;
    case "refunded":
    case "revoked":
      metrics.revenueEvents.refunds++;
      break;
    case "billing_issue":
    case "grace_period_expired":
      metrics.revenueEvents.billingIssues++;
      break;
    case "billing_recovered":
      metrics.revenueEvents.graceRecoveries++;
      break;
  }

  if (REVENUE_CRITICAL_EVENTS.includes(eventType) && event) {
    logger.warn("Revenue-critical event detected", {
      eventType,
      alertLevel: "high",
      metrics: metrics.revenueEvents,
    });

    sendSubscriptionAlert(eventType, {
      platform: event.platform,
      productId: event.subscription.productId,
      userId: event.subscription.appUserId,
      originalTransactionId: event.subscription.originalTransactionId,
      status: event.subscription.status,
    }).catch((err) => {
      logger.warn("Failed to send subscription alert", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }
}

const ERROR_RATE_THRESHOLD = 15;
const ERROR_RATE_CHECK_INTERVAL = 100;
let lastErrorRateCheck = 0;

export function checkErrorRateAndAlert(): void {
  if (metrics.requestsTotal - lastErrorRateCheck < ERROR_RATE_CHECK_INTERVAL) {
    return;
  }

  lastErrorRateCheck = metrics.requestsTotal;

  const errorRate = metrics.requestsTotal > 10
    ? (metrics.requestsError / metrics.requestsTotal) * 100
    : 0;

  if (errorRate > ERROR_RATE_THRESHOLD) {
    logger.error("High error rate detected", {
      errorRate: errorRate.toFixed(2),
      total: metrics.requestsTotal,
      errors: metrics.requestsError,
    });

    sendErrorRateAlert(
      errorRate,
      metrics.requestsTotal,
      metrics.requestsError,
    ).catch((err) => {
      logger.warn("Failed to send error rate alert", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }
}
