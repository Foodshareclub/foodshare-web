/**
 * Analytics Configuration
 *
 * Extracted from `api-v1-analytics/index.ts` — no changes.
 */

export const CONFIG = {
  version: "1.1.0",
  batchSize: 500,
  /**
   * Incremental mode exports a bounded recent window of daily_stats rows
   * so the daily cron self-heals missed runs. daily_stats is one row per
   * day, so this is cheap and idempotent (INSERT OR REPLACE on date).
   */
  incrementalWindowDays: 14,
};
