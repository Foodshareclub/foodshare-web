/**
 * Subscription Webhook Handler (merged from subscription-webhook)
 *
 * Cross-platform webhook handler for subscription lifecycle events:
 * - Apple App Store (iOS)
 * - Google Play (Android)
 * - Stripe (Web)
 *
 * Features:
 * - Circuit breaker protection for database operations
 * - Retry with exponential backoff for transient failures
 * - Request deduplication to prevent double processing
 * - Comprehensive error tracking and alerting
 * - Performance monitoring with percentile metrics
 * - Rate limiting for webhook spam protection
 *
 * Module layout (t_a614e5d2 split — behaviour-preserving; the four public
 * exports are unchanged):
 * - lib/verification.ts  webhook signature verification (security-critical)
 * - lib/detect.ts        platform detection + handler registry
 * - lib/processing.ts    request orchestration (handleWebhook)
 * - lib/db.ts            billing RPCs + circuit-breaker configuration
 * - lib/metrics.ts       counters, latency, revenue, error-rate alerting
 * - lib/guards.ts        rate limiting + dedup caches
 * - lib/resilience.ts    retry with exponential backoff
 * - lib/validation.ts    event field validation
 * - lib/config.ts        tuning constants
 * - lib/health.ts        health + metrics endpoints
 */

export { handleWebhook } from "./lib/processing.ts";
export { validateStatusTransition } from "./lib/db.ts";
export { getWebhookHealthData, getWebhookMetricsData } from "./lib/health.ts";
