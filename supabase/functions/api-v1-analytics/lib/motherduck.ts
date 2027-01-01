/**
 * MotherDuck Client + Schema Setup
 *
 * Token retrieval, query execution, SQL escaping, warehouse DDL.
 */

// @ts-types="npm:@types/pg@8.23.1"
import pg from "pg";
import { ServerError } from "../../_shared/errors.ts";
import { logger } from "../../_shared/logger.ts";
import { getSupabaseClient } from "../../_shared/supabase.ts";

export async function getMotherDuckToken(): Promise<string> {
  const supabase = getSupabaseClient();

  const { data, error } = await supabase.rpc("get_vault_secret", {
    secret_name: "MOTHERDUCK_TOKEN",
  });

  if (error || !data) {
    throw new ServerError("Missing MOTHERDUCK_TOKEN in Vault");
  }

  return data;
}

export type WarehouseQuery = (sql: string) => Promise<Array<Record<string, unknown>>>;

export async function withMotherDuck<T>(
  run: (query: WarehouseQuery) => Promise<T>,
): Promise<T> {
  const client = new pg.Client({
    host: "pg.us-east-1-aws.motherduck.com",
    port: 5432,
    database: "md:",
    user: "postgres",
    password: await getMotherDuckToken(),
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 5_000,
    query_timeout: 15_000,
  });

  client.on("error", () => logger.warn("MotherDuck connection closed unexpectedly"));

  try {
    try {
      await client.connect();
    } catch {
      throw new ServerError("MotherDuck connection failed");
    }
    return await run(async (sql) => {
      try {
        const result = await client.query(sql);
        return result.rows;
      } catch (error) {
        const code = (error as { code?: unknown })?.code;
        const detail = typeof code === "string" && /^[A-Z0-9]{5}$/.test(code)
          ? ` (SQLSTATE ${code})`
          : "";
        throw new MotherDuckQueryError(detail, code);
      }
    });
  } finally {
    // Closing the session rolls back an uncommitted sync transaction.
    await client.end();
  }
}

export class MotherDuckQueryError extends ServerError {
  constructor(detail: string, readonly sqlState: unknown) {
    super(`MotherDuck query failed${detail}`);
  }
}

export function escapeValue(s: unknown): string {
  if (s === null || s === undefined) return "NULL";
  if (typeof s === "boolean") return s ? "TRUE" : "FALSE";
  if (typeof s === "number") return String(s);
  return `'${String(s).replace(/'/g, "''")}'`;
}

export function getServiceRoleClient() {
  return getSupabaseClient();
}

export async function ensureSchema(query: WarehouseQuery): Promise<void> {
  // Aggregate-only warehouse surface (card t_f970a9f9, ruling 2026-12-22):
  // the sole synced table is the COUNT-only daily rollup. No identifier,
  // contact, or location column exists in this DDL.
  await query(
    `CREATE TABLE IF NOT EXISTS daily_stats (
      date DATE PRIMARY KEY,
      new_users INTEGER,
      active_users INTEGER,
      returning_users INTEGER,
      new_listings INTEGER,
      completed_shares INTEGER,
      messages_sent INTEGER,
      notifications_sent INTEGER,
      top_categories JSON,
      computed_at TIMESTAMP
    )`,
  );

  // Existing warehouse tables predate the notifications aggregate.
  await query("ALTER TABLE daily_stats ADD COLUMN IF NOT EXISTS notifications_sent INTEGER");

  // Remediation completion: the former row-level sync created user,
  // listing, favorite, review, room, and event tables in the warehouse
  // (contact details, coordinates, user linkage), and web-originated
  // syncs left activity rollups behind. The aggregate-only ruling
  // forbids row-level PII in the warehouse, so every legacy row-level
  // table is dropped here, whether or not a current path created it.
  // No-op when the tables were never created (the sync failed closed
  // on the broken MOTHERDUCK_TOKEN vault value per
  // docs/ROTATION_RUNBOOK_2026-11-14). The last two names are
  // warehouse-only: the distinct Postgres public tables of the same
  // name are untouched by this DDL.
  for (
    const legacy of [
      "full_users",
      "full_listings",
      "events",
      "full_favorites",
      "full_reviews",
      "full_rooms",
      "user_activity_summary",
      "post_activity_daily_stats",
    ]
  ) {
    await query(`DROP TABLE IF EXISTS ${legacy}`);
  }

  await query(
    `CREATE TABLE IF NOT EXISTS sync_metadata (
      table_name VARCHAR PRIMARY KEY,
      last_sync_at TIMESTAMP,
      records_synced INTEGER,
      sync_mode VARCHAR
    )`,
  );
}
