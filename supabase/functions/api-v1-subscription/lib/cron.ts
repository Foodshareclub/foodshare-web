/**
 * Subscription cron tasks: DLQ processing, daily metrics, event cleanup,
 * health report, and the runCronTasks orchestrator. Extracted verbatim
 * from index.ts (t_fc851fd8 split — moved bytes unchanged; `export` added
 * where routes.ts consumes them).
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import { ForbiddenError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { verifyServiceAuth as verifyCronAuth } from "../../_shared/service-auth.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";
import { sendDLQAlert, sendTelegramAlert } from "../../_shared/telegram-alerts.ts";

// =============================================================================
// Service Role Client (for cron tasks)
// =============================================================================

const getServiceRoleClient = getSupabaseClient;

// =============================================================================
// Cron Handlers (from subscription-cron)
// =============================================================================

interface CronResult {
  dlq: { processed: number; expired: number; pending: number };
  metrics: { updated: boolean; date: string };
  cleanup: { deleted: number } | null;
  healthReport: boolean;
}

async function processDLQ(
  supabase: ReturnType<typeof getServiceRoleClient>,
): Promise<{ processed: number; expired: number; pending: number }> {
  try {
    const { data: rawDlq, error } = await supabase.rpc("billing_process_dlq");

    if (error) {
      logger.error("Failed to process DLQ", new Error(error.message));
      return { processed: 0, expired: 0, pending: 0 };
    }

    // `billing_process_dlq` is not in the local catalog, so the result
    // arrives untyped; the shape is set by the SQL function.
    const data = rawDlq as unknown as
      | { processed: number; expired: number }
      | null;

    const { count } = await supabase
      .schema("billing")
      .from("subscription_events_dlq")
      .select("*", { count: "exact", head: true })
      .is("resolved_at", null);

    const result = {
      processed: data?.processed || 0,
      expired: data?.expired || 0,
      pending: count || 0,
    };

    if (result.pending > 20) {
      const { data: breakdown } = await supabase
        .schema("billing")
        .from("subscription_events_dlq")
        .select("platform")
        .is("resolved_at", null);

      const platformCounts: Record<string, number> = {};
      breakdown?.forEach((row: { platform: string }) => {
        platformCounts[row.platform] = (platformCounts[row.platform] || 0) + 1;
      });

      await sendDLQAlert(result.pending, platformCounts);
    }

    logger.info("DLQ processed", result);
    return result;
  } catch (error) {
    logger.error(
      "DLQ processing failed",
      error instanceof Error ? error : new Error(String(error)),
    );
    return { processed: 0, expired: 0, pending: 0 };
  }
}

async function updateDailyMetrics(
  supabase: ReturnType<typeof getServiceRoleClient>,
): Promise<{ updated: boolean; date: string }> {
  const now = new Date();
  const hour = now.getUTCHours();
  const date = now.toISOString().split("T")[0];

  if (hour !== 0) {
    return { updated: false, date };
  }

  try {
    const { data, error } = await supabase.rpc("billing_update_daily_metrics", {
      p_date: date,
    });

    if (error) {
      logger.error("Failed to update metrics", new Error(error.message));
      return { updated: false, date };
    }

    logger.info("Daily metrics updated", { date, data });
    return { updated: true, date };
  } catch (error) {
    logger.error(
      "Metrics update failed",
      error instanceof Error ? error : new Error(String(error)),
    );
    return { updated: false, date };
  }
}

async function cleanupOldEvents(
  supabase: ReturnType<typeof getServiceRoleClient>,
): Promise<{ deleted: number } | null> {
  const now = new Date();
  const day = now.getUTCDay();
  const hour = now.getUTCHours();

  if (day !== 0 || hour !== 0) {
    return null;
  }

  try {
    const { data, error } = await supabase.rpc("billing_cleanup_old_events", {
      p_retention_days: 90,
    });

    if (error) {
      logger.error("Failed to cleanup events", new Error(error.message));
      return { deleted: 0 };
    }

    // The catalog types this return as `Json`; the shape is set by the
    // SQL function (jsonb with the two deletion counters).
    const counts = data as unknown as
      | { deleted_events: number; deleted_dlq: number }
      | null;

    const result = {
      deleted: (counts?.deleted_events || 0) + (counts?.deleted_dlq || 0),
    };

    logger.info("Old events cleaned up", counts ?? undefined);
    return result;
  } catch (error) {
    logger.error(
      "Cleanup failed",
      error instanceof Error ? error : new Error(String(error)),
    );
    return { deleted: 0 };
  }
}

async function sendHealthReport(
  supabase: ReturnType<typeof getServiceRoleClient>,
): Promise<boolean> {
  const now = new Date();
  const hour = now.getUTCHours();

  if (hour !== 8) {
    return false;
  }

  try {
    const { data: health } = await supabase
      .schema("billing")
      .from("subscription_health")
      .select("*");

    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000)
      .toISOString()
      .split("T")[0];

    const { data: metrics } = await supabase
      .schema("billing")
      .from("subscription_metrics")
      .select("*")
      .eq("metric_date", yesterday);

    const { data: dlq } = await supabase
      .schema("billing")
      .from("dlq_summary")
      .select("*");

    await sendTelegramAlert(
      "low",
      "Daily Subscription Health Report",
      {
        Date: yesterday,
        "Active Subscriptions": health?.reduce(
          (sum: number, h: { active_count: number }) => sum + h.active_count,
          0,
        ) || 0,
        "New Yesterday": metrics?.reduce(
          (sum: number, m: { new_subscriptions: number }) => sum + m.new_subscriptions,
          0,
        ) || 0,
        "Churned Yesterday": metrics?.reduce(
          (sum: number, m: { churned_subscriptions: number }) => sum + m.churned_subscriptions,
          0,
        ) || 0,
        "DLQ Pending": dlq?.reduce((sum: number, d: { pending: number }) => sum + d.pending, 0) ||
          0,
      },
      { throttleKey: "health-report:daily" },
    );

    return true;
  } catch (error) {
    logger.error(
      "Health report failed",
      error instanceof Error ? error : new Error(String(error)),
    );
    return false;
  }
}

export async function runCronTasks(ctx: HandlerContext): Promise<Response> {
  if (!verifyCronAuth(ctx.request)) {
    logger.warn("Unauthorized cron request", {
      ip: ctx.request.headers.get("x-forwarded-for"),
    });
    throw new ForbiddenError("Unauthorized cron request");
  }

  const startTime = performance.now();
  const supabase = getServiceRoleClient();

  const [dlqResult, metricsResult, cleanupResult, healthResult] = await Promise
    .all([
      processDLQ(supabase),
      updateDailyMetrics(supabase),
      cleanupOldEvents(supabase),
      sendHealthReport(supabase),
    ]);

  const result: CronResult = {
    dlq: dlqResult,
    metrics: metricsResult,
    cleanup: cleanupResult,
    healthReport: healthResult,
  };

  const durationMs = Math.round(performance.now() - startTime);

  logger.info("Cron completed", { ...result, durationMs });

  return ok({ ...result, durationMs }, ctx);
}
