/**
 * Aggregate Warehouse Sync (daily_stats only)
 *
 * Exports the platform-wide daily rollup to MotherDuck for growth
 * analysis. This is the aggregate-only remediation of the former
 * row-level sync (card t_f970a9f9, ruling recorded on the card
 * 2026-12-22): the previous row-level user and listing sync paths
 * pushed profile contact details and listing coordinates to the
 * third-party warehouse, which the "no row-level PII" acceptance
 * criterion and the aggregate-only ruling both forbid. Those code
 * paths are removed, not narrowed.
 *
 * The only source is `public.daily_stats` — COUNT-only daily metrics
 * (new_users, active_users, new_listings, completed_shares, ...) with
 * no per-user identifiers, per docs/ANALYTICS_PII_REVIEW_2026-12-17.md
 * ("aggregate-only rollups: no per-user identifiers — no PII action").
 *
 * Modes:
 * - `incremental` (daily cron): export a bounded recent window so a
 *   missed run self-heals; idempotent upserts on `date`.
 * - `full`: export every row (admin-triggered recovery).
 */

import { ServerError } from "../../_shared/errors.ts";
import { CONFIG } from "./config.ts";
import { escapeValue, executeMotherDuckQuery, getServiceRoleClient } from "./motherduck.ts";

/**
 * The exact column list exported to the warehouse. This is a closed
 * allow-list: anything not here never leaves Supabase. The analytics
 * no-PII test asserts no identifier column appears in it.
 */
export const DAILY_STATS_COLUMNS = [
  "date",
  "new_users",
  "active_users",
  "returning_users",
  "new_listings",
  "completed_shares",
  "expired_listings",
  "messages_sent",
  "notifications_sent",
  "searches_performed",
  "active_cities",
  "top_categories",
  "computed_at",
] as const;

/**
 * Build one INSERT OR REPLACE statement for a batch of daily_stats rows.
 * Pure function: rows in, SQL out. jsonb columns (active_cities,
 * top_categories) arrive from supabase-js as JS values and are serialized
 * to JSON text for the warehouse JSON columns.
 */
export function buildDailyStatsInsertSql(rows: Array<Record<string, unknown>>): string {
  const values = rows
    .map((row) => {
      const cells = DAILY_STATS_COLUMNS.map((column) => {
        const value = row[column];
        if (value !== null && typeof value === "object") {
          return escapeValue(JSON.stringify(value));
        }
        return escapeValue(value);
      });
      return `(${cells.join(", ")})`;
    })
    .join(",");

  return `INSERT OR REPLACE INTO daily_stats (${DAILY_STATS_COLUMNS.join(", ")}) VALUES ${values}`;
}

export async function syncDailyStats(
  mdToken: string,
  mode: "full" | "incremental",
): Promise<number> {
  const supabase = getServiceRoleClient();

  if (mode === "full") {
    await executeMotherDuckQuery(mdToken, "DELETE FROM daily_stats");
  }

  let query = supabase.from("daily_stats").select(DAILY_STATS_COLUMNS.join(", "));

  if (mode === "incremental") {
    // Bounded recent window: the daily cron self-heals missed runs and
    // picks up late corrections without rescanning history.
    const since = new Date(Date.now() - CONFIG.incrementalWindowDays * 24 * 60 * 60 * 1000);
    query = query.gte("date", since.toISOString().slice(0, 10));
  }

  const { data: rows, error } = await query;
  if (error) {
    throw new ServerError(`Failed to fetch daily_stats: ${error.message}`);
  }
  if (!rows || rows.length === 0) return 0;

  const typedRows = rows as unknown as Array<Record<string, unknown>>;
  for (let i = 0; i < typedRows.length; i += CONFIG.batchSize) {
    const batch = typedRows.slice(i, i + CONFIG.batchSize);
    await executeMotherDuckQuery(mdToken, buildDailyStatsInsertSql(batch));
  }

  return typedRows.length;
}
