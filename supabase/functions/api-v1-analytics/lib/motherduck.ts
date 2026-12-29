/**
 * MotherDuck Client + Schema Setup
 *
 * Token retrieval, query execution, SQL escaping, warehouse DDL.
 * Extracted from `api-v1-analytics/index.ts` — no logic changes.
 */

import { ServerError } from "../../_shared/errors.ts";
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

export async function executeMotherDuckQuery(
  token: string,
  sql: string,
): Promise<unknown> {
  const response = await fetch("https://api.motherduck.com/v1/sql", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new ServerError(
      `MotherDuck API error: ${response.status} - ${errorText}`,
    );
  }

  return response.json();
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

export async function ensureSchema(mdToken: string): Promise<void> {
  // Aggregate-only warehouse surface (card t_f970a9f9, ruling 2026-12-22):
  // the sole synced table is the COUNT-only daily rollup. No identifier,
  // contact, or location column exists in this DDL.
  await executeMotherDuckQuery(
    mdToken,
    `CREATE TABLE IF NOT EXISTS daily_stats (
      date DATE PRIMARY KEY,
      new_users INTEGER,
      active_users INTEGER,
      returning_users INTEGER,
      new_listings INTEGER,
      completed_shares INTEGER,
      expired_listings INTEGER,
      messages_sent INTEGER,
      notifications_sent INTEGER,
      searches_performed INTEGER,
      active_cities JSON,
      top_categories JSON,
      computed_at TIMESTAMP,
      synced_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`,
  );

  // Remediation completion: the former row-level sync created user,
  // listing, and event tables in the warehouse (contact details,
  // coordinates, user linkage). The aggregate-only ruling forbids
  // row-level PII in the warehouse, so any table those paths left
  // behind is dropped here. No-op when the tables were never created
  // (the sync failed closed on the broken MOTHERDUCK_TOKEN vault value
  // per docs/ROTATION_RUNBOOK_2026-11-14).
  for (const legacy of ["full_users", "full_listings", "events"]) {
    await executeMotherDuckQuery(mdToken, `DROP TABLE IF EXISTS ${legacy}`);
  }

  await executeMotherDuckQuery(
    mdToken,
    `CREATE TABLE IF NOT EXISTS sync_metadata (
      table_name VARCHAR PRIMARY KEY,
      last_sync_at TIMESTAMP,
      records_synced INTEGER,
      sync_mode VARCHAR
    )`,
  );
}
