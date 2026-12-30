/**
 * AI Budget Guardrails — shared helper (design doc t_ea237122 rev 2, card
 * t_06350342).
 *
 * Thin edge-side wrapper over the `consume_ai_budget` RPC (migration
 * 20261216040000): the RPC is the sole budget path — SECURITY DEFINER,
 * service_role-only, post-increment verdict under one row lock. Enforcement
 * model: pre-consume an estimate before the provider call (hard cap), log
 * the actual afterwards (metering via ai_usage_log).
 *
 * Fail semantics:
 * - RPC error / non-verdict payload → DENY (fail-closed; the estate's
 *   limiter convention — an unavailable budget must not become unlimited).
 * - No service client constructible (unit-test / local harness without
 *   Supabase env) → ALLOW with a warning. Production edge functions always
 *   have env (the request factory itself requires it), so this branch is
 *   test-only and keeps existing DI tests green.
 */

import { AiBudgetExceededError } from "./errors.ts";
import { logger } from "./logger.ts";
import { getSupabaseClient } from "./supabase.ts";

export const AI_BUDGET_ZERO_UUID = "00000000-0000-0000-0000-000000000000";

// deno-lint-ignore no-explicit-any
type RpcClient = any;

/**
 * Atomically consume `amount` units of `feature` budget for `userId` (NULL =
 * global-only consume, e.g. service-driven queue batches). Returns the
 * verdict: true = reserved, false = denied or the budget could not be checked.
 */
export async function consumeAiBudget(
  feature: string,
  userId: string | null,
  amount = 1,
  client?: RpcClient,
): Promise<boolean> {
  let db: RpcClient;
  try {
    db = client ?? getSupabaseClient();
  } catch (err) {
    logger.warn("AI budget gate unenforceable: no service client", {
      feature,
      error: String(err),
    });
    return false;
  }
  try {
    const { data, error } = await db.rpc("consume_ai_budget", {
      p_feature: feature,
      p_user: userId,
      p_amount: amount,
    });
    if (error) {
      logger.error(
        `consume_ai_budget failed for ${feature} (fail-closed)`,
        new Error(error.message),
      );
      return false;
    }
    return data === true;
  } catch (err) {
    logger.error(
      `consume_ai_budget threw for ${feature} (fail-closed)`,
      err instanceof Error ? err : new Error(String(err)),
    );
    return false;
  }
}

export interface AiUsageEntry {
  feature: string;
  userId?: string | null;
  postId?: number | null;
  provider?: string;
  model?: string;
  amount: number;
  requestId?: string;
  client?: RpcClient;
}

/**
 * Append an actual-usage row to ai_usage_log (metering only — never throws;
 * a failed ledger write must not break the request it describes).
 */
export async function logAiUsage(entry: AiUsageEntry): Promise<void> {
  try {
    const db = entry.client ?? getSupabaseClient();
    const { error } = await db.from("ai_usage_log").insert({
      feature: entry.feature,
      user_id: entry.userId ?? null,
      post_id: entry.postId ?? null,
      provider: entry.provider ?? null,
      model: entry.model ?? null,
      amount: entry.amount,
      request_id: entry.requestId ?? null,
    });
    if (error) {
      logger.warn("ai_usage_log insert failed", {
        feature: entry.feature,
        error: error.message,
      });
    }
  } catch (err) {
    logger.warn("ai_usage_log insert threw", {
      feature: entry.feature,
      error: String(err),
    });
  }
}

/** Rough token estimate: ~4 chars per token. Good enough for a pre-consume cap. */
export function estimateTextTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Pre-consume estimate for a chat call: prompt estimate + completion cap. */
export function estimateChatTokens(messages: unknown[], maxTokens: number): number {
  let chars = 0;
  for (const message of messages) {
    chars += typeof message === "string" ? message.length : JSON.stringify(message).length;
  }
  return Math.ceil(chars / 4) + maxTokens;
}

/** The queue can resume this work after its cloud allowance resets. */
export class EnrichCloudBudgetExhausted extends AiBudgetExceededError {
  constructor() {
    super("enrich");
  }
}

export async function reserveEnrichCloudRequest(client?: RpcClient): Promise<void> {
  if (!await consumeAiBudget("enrich", null, 1, client)) {
    throw new EnrichCloudBudgetExhausted();
  }
}
