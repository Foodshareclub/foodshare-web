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
import { escapeValue, getServiceRoleClient, type WarehouseQuery } from "./motherduck.ts";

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
  write: WarehouseQuery,
  mode: "full" | "incremental",
): Promise<number> {
  const supabase = getServiceRoleClient();
  const since = new Date(Date.now() - CONFIG.incrementalWindowDays * 24 * 60 * 60 * 1000);

  if (mode === "full") {
    await write("DELETE FROM daily_stats");
  }

  let lastDate = mode === "incremental" ? since.toISOString().slice(0, 10) : null;
  let count = 0;
  while (true) {
    let query = supabase.from("daily_stats").select(DAILY_STATS_COLUMNS.join(", "))
      .order("date").limit(CONFIG.batchSize);
    if (lastDate !== null) {
      query = count === 0 ? query.gte("date", lastDate) : query.gt("date", lastDate);
    }

    const { data, error } = await query;
    if (error) {
      throw new ServerError(`Failed to fetch daily_stats: ${error.message}`);
    }
    const rows = data as unknown as Array<Record<string, unknown> & { date: string }>;
    if (rows.length === 0) return count;

    await write(buildDailyStatsInsertSql(rows));
    count += rows.length;
    if (rows.length < CONFIG.batchSize) return count;
    lastDate = rows[rows.length - 1].date;
  }
}
