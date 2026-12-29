/**
 * Exported route handlers (extracted verbatim from the queue.ts monolith).
 *
 * GET / — queue stats; POST /process — email batch; POST /process/automation
 * — automation drip batch. All three gate on service/cron auth first.
 */

import { z } from "zod";
import { type HandlerContext, ok } from "../../../_shared/api-handler.ts";
import { AppError } from "../../../_shared/errors.ts";
import { logger } from "../../../_shared/logger.ts";
import {
  type AutomationQueueItem,
  getServiceRoleClient,
  requireServiceAuth,
  VERSION,
} from "../utils.ts";
import type { automationProcessSchema, processSchema } from "../schemas.ts";
import { STALE_CLAIM_SECONDS } from "./constants.ts";
import { processAutomationQueueItem } from "./automation.ts";
import { processEmailQueue } from "./processing.ts";

// =============================================================================
// Exported Route Handlers
// =============================================================================

/** GET / — Queue stats (service/cron auth) */
export async function handleGetStats(ctx: HandlerContext): Promise<Response> {
  requireServiceAuth(ctx.request);

  const supabase = getServiceRoleClient();

  const [pending, failed, sent] = await Promise.all([
    supabase
      .from("email_delivery_log")
      .select("*", { count: "exact", head: true })
      .eq("status", "pending"),
    supabase
      .from("email_delivery_log")
      .select("*", { count: "exact", head: true })
      .eq("status", "failed"),
    supabase
      .from("email_delivery_log")
      .select("*", { count: "exact", head: true })
      .eq("status", "sent"),
  ]);

  return ok(
    {
      queue: {
        pending: pending.count ?? 0,
        failed: failed.count ?? 0,
        sent: sent.count ?? 0,
      },
      version: VERSION,
      timestamp: new Date().toISOString(),
    },
    ctx,
  );
}

/** POST /process — Process batch from queue (service/cron auth) */
export async function handleProcess(
  ctx: HandlerContext<z.infer<typeof processSchema>>,
): Promise<Response> {
  requireServiceAuth(ctx.request);

  const { batchSize, dryRun, provider } = ctx.body;
  const requestId = ctx.ctx.requestId;
  const startTime = performance.now();

  logger.info("Processing email queue", {
    requestId,
    batchSize,
    dryRun,
    provider,
  });

  const result = await processEmailQueue(
    requestId,
    batchSize,
    dryRun,
    provider,
  );
  result.durationMs = Math.round(performance.now() - startTime);

  logger.info("Email queue processing complete", {
    requestId,
    ...result,
  });

  return ok({ ...result, requestId }, ctx);
}

/** POST /process/automation — Process automation drip queue (service/cron auth) */
export async function handleProcessAutomation(
  ctx: HandlerContext<z.infer<typeof automationProcessSchema>>,
): Promise<Response> {
  requireServiceAuth(ctx.request);

  const { batchSize, concurrency, dryRun } = ctx.body;
  const startTime = performance.now();

  logger.info("Processing automation queue", {
    batchSize,
    concurrency,
    dryRun,
  });

  const supabase = getServiceRoleClient();

  // `claim_automation_queue` claims atomically: it marks each row
  // `processing` in the same transaction that selects it, and returns rows
  // stranded by a crashed run to the queue first. The select it replaces
  // was a plain `.eq("status", "pending")` with no lock and no claim, so
  // two overlapping cron ticks read the same rows and both sent. See
  // supabase/migrations/20261001000000_automation_queue_claims.sql.
  const { data: claimed, error: fetchError } = await supabase.rpc(
    "claim_automation_queue",
    {
      p_batch_size: batchSize,
      p_stale_after_seconds: STALE_CLAIM_SECONDS,
    },
  );

  if (fetchError) {
    throw new AppError(
      `Failed to claim automation queue: ${fetchError.message}`,
      "QUEUE_FETCH_FAILED",
      500,
    );
  }

  const queueItems = (claimed ?? []) as AutomationQueueItem[];

  if (!queueItems.length) {
    return ok({
      success: true,
      message: "No pending automation emails to process",
      dryRun,
      processed: 0,
      successful: 0,
      failed: 0,
      durationMs: Math.round(performance.now() - startTime),
    }, ctx);
  }

  const results: Awaited<ReturnType<typeof processAutomationQueueItem>>[] = [];
  for (let i = 0; i < queueItems.length; i += concurrency) {
    const chunk = queueItems.slice(i, i + concurrency);
    const chunkResults = await Promise.all(
      chunk.map((item) =>
        processAutomationQueueItem(
          supabase,
          item,
          dryRun,
        )
      ),
    );
    results.push(...chunkResults);
  }

  // Every claimed row owes the queue an outcome. A dry run has sent nothing,
  // so its rows are released in one call — the same obligation the email
  // queue's dry run meets with `release_email_claims`.
  if (dryRun) {
    const { error: releaseError } = await supabase.rpc(
      "release_automation_claims",
      {
        p_ids: queueItems.map((item) => item.id),
      },
    );
    if (releaseError) {
      // Not fatal: the stale window returns them, so the cost is a delay
      // rather than a lost email. Logged loudly because a persistent
      // failure here means every dry run strands its batch for 15 minutes.
      logger.error(
        "Failed to release automation claims; they return after the stale window",
        {
          count: queueItems.length,
          error: releaseError.message,
        },
      );
    }
  }

  const successful = results.filter((r) => r.success);
  const failed = results.filter((r) => !r.success);

  logger.info("Automation queue processing complete", {
    processed: results.length,
    successful: successful.length,
    failed: failed.length,
    dryRun,
    durationMs: Math.round(performance.now() - startTime),
  });

  return ok({
    success: true,
    message: dryRun ? "Dry run completed" : "Automation queue processed",
    dryRun,
    processed: results.length,
    successful: successful.length,
    failed: failed.length,
    avgLatencyMs: results.length > 0
      ? Math.round(
        results.reduce((sum, r) => sum + r.latencyMs, 0) / results.length,
      )
      : 0,
    errors: failed.map((f) => ({ id: f.id, error: f.error })),
    durationMs: Math.round(performance.now() - startTime),
  }, ctx);
}
