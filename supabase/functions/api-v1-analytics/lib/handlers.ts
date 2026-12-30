/**
 * Analytics Route Handlers (status + sync)
 *
 * Extracted from `api-v1-analytics/index.ts` — no logic changes.
 */

import { type HandlerContext, ok } from "../../_shared/api-handler.ts";
import type { createHealthHandler } from "../../_shared/health-handler.ts";
import { logger } from "../../_shared/logger.ts";
import { requireServiceAuth } from "../../_shared/service-auth.ts";
import { CONFIG } from "./config.ts";
import { ensureSchema, withMotherDuck } from "./motherduck.ts";
import { getSyncStatus, updateSyncMetadata } from "./sync-metadata.ts";
import type { SyncRequest } from "./schemas.ts";
import { syncDailyStats } from "./sync.ts";

export function createRouteHandlers(
  healthCheck: ReturnType<typeof createHealthHandler>,
) {
  async function handleGetStatus(ctx: HandlerContext): Promise<Response> {
    const url = new URL(ctx.request.url);
    const path = url.pathname;

    // GET /health
    if (path.endsWith("/health")) {
      return healthCheck(ctx);
    }

    requireServiceAuth(ctx.request);

    // GET / — return sync status, or trigger incremental sync for cron
    const isCron = ctx.headers.get("x-supabase-cron") === "true" ||
      url.searchParams.get("cron") === "true";

    if (isCron) {
      return handleSync({
        ...ctx,
        body: { mode: "incremental" as const },
      } as HandlerContext<SyncRequest>);
    }

    // Return sync status
    const syncStatus = await withMotherDuck(getSyncStatus);

    return ok({
      version: CONFIG.version,
      tables: syncStatus,
    }, ctx);
  }

  async function handleSync(ctx: HandlerContext<SyncRequest>): Promise<Response> {
    requireServiceAuth(ctx.request);
    const startTime = performance.now();
    const mode = ctx.body.mode || "incremental";

    logger.info("Starting analytics sync", { mode });

    const statsCount = await withMotherDuck(async (query) => {
      await query("BEGIN");
      await ensureSchema(query);
      const count = await syncDailyStats(query, mode);
      await updateSyncMetadata(query, "daily_stats", count, mode);
      await query("COMMIT");
      return count;
    });

    const durationMs = Math.round(performance.now() - startTime);

    logger.info("Analytics sync complete", {
      mode,
      dailyStats: statsCount,
      durationMs,
    });

    return ok(
      {
        mode,
        synced: { dailyStats: statsCount },
        durationMs,
        lastSyncAt: new Date().toISOString(),
      },
      ctx,
    );
  }

  return { handleGetStatus, handleSync };
}
