/**
 * Classification of Airtable read failures into operator-actionable responses.
 *
 * @module api-v1-partner-lacf-sync/lib/airtable-failure
 */

import { logger } from "../../_shared/logger.ts";
import { AirtableCallBudgetExceeded, AirtableError } from "../../_shared/partner-sync/airtable.ts";
import { NETWORK } from "./constants.ts";

/**
 * A failed Airtable read is an upstream condition, not an internal crash.
 * Return the reason the cron/cleanup log can act on: 403 is permission or
 * plan/quota, 429 is rate limiting, and a run-budget stop is visible too.
 */
export function airtableFailureResponse(error: unknown): Response | null {
  if (error instanceof AirtableCallBudgetExceeded) {
    logger.warn("Partner Airtable run budget exceeded", {
      network: NETWORK,
      api_calls: error.apiCalls ?? null,
      max_calls: error.maxCalls,
    });
    return Response.json(
      {
        network: NETWORK,
        outcome: "airtable_call_budget_exceeded",
        message: error.message,
        api_calls: error.apiCalls ?? null,
        max_calls: error.maxCalls,
      },
      { status: 503 },
    );
  }

  if (error instanceof AirtableError) {
    const outcome = error.status === 429
      ? "airtable_rate_limited"
      : error.status === 403
      ? "airtable_forbidden"
      : "airtable_unavailable";
    logger.warn("Partner Airtable read failed", {
      network: NETWORK,
      upstream_status: error.status,
      upstream_error_type: error.upstreamType ?? null,
      retry_after_seconds: error.retryAfterSeconds ?? null,
      api_calls: error.apiCalls ?? null,
    });
    const headers = error.retryAfterSeconds === undefined
      ? undefined
      : { "retry-after": String(error.retryAfterSeconds) };
    return Response.json(
      {
        network: NETWORK,
        outcome,
        upstream_status: error.status,
        upstream_error_type: error.upstreamType ?? null,
        retry_after_seconds: error.retryAfterSeconds ?? null,
        api_calls: error.apiCalls ?? null,
      },
      { status: error.status === 429 ? 503 : 502, headers },
    );
  }

  return null;
}
