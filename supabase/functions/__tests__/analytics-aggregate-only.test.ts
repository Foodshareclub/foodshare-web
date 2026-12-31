/**
 * Aggregate-only warehouse export — no row-level PII (card t_f970a9f9).
 *
 * The MotherDuck analytics export is sanctioned AGGREGATE-ONLY (ruling
 * recorded on the card 2026-12-22). These tests are the regression
 * tripwire: the export column allow-list must stay COUNT-only, and the
 * former row-level sync paths (profiles, listing coordinates) must not
 * come back.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { CONFIG } from "../api-v1-analytics/lib/config.ts";
import { buildDailyStatsInsertSql, DAILY_STATS_COLUMNS } from "../api-v1-analytics/lib/sync.ts";

const FORBIDDEN_TOKENS = [
  "email",
  "nickname",
  "first_name",
  "second_name",
  "last_seen",
  "latitude",
  "longitude",
  "profile_id",
  "user_id",
  "ip_address",
  "user_agent",
] as const;

Deno.test("analytics export column allow-list contains no identifier columns", () => {
  for (const column of DAILY_STATS_COLUMNS) {
    for (const forbidden of FORBIDDEN_TOKENS) {
      assert(
        !column.toLowerCase().includes(forbidden),
        `export column "${column}" contains forbidden token "${forbidden}"`,
      );
    }
  }
  // The rollup must stay date-keyed and count-shaped.
  assertEquals(DAILY_STATS_COLUMNS[0], "date");
  assert(DAILY_STATS_COLUMNS.includes("new_users"));
  assert(DAILY_STATS_COLUMNS.includes("active_users"));
  assert(DAILY_STATS_COLUMNS.includes("new_listings"));
});

Deno.test("analytics export SQL builder emits the full allow-list per row", () => {
  const sql = buildDailyStatsInsertSql([
    {
      date: "2026-12-21",
      new_users: 3,
      active_users: 10,
      returning_users: 2,
      new_listings: 5,
      completed_shares: 1,
      expired_listings: 0,
      messages_sent: 7,
      notifications_sent: 12,
      searches_performed: 4,
      active_cities: ["Sacramento"],
      top_categories: [{ category: "food", count: 2 }],
      computed_at: "2026-12-22T00:05:00+00:00",
    },
  ]);
  assertStringIncludes(sql, "INSERT OR REPLACE INTO daily_stats");
  for (const column of DAILY_STATS_COLUMNS) {
    assertStringIncludes(sql, column);
  }
  // jsonb columns serialize to JSON text, wrapped in SQL single quotes.
  assertStringIncludes(sql, "'[\"Sacramento\"]'");
  // Incremental window keeps the daily cron bounded and self-healing.
  assert(CONFIG.incrementalWindowDays > 0);
});

Deno.test("ensureSchema drops every legacy row-level warehouse table", async () => {
  // The aggregate-only ruling (t_f970a9f9, extended by t_6087371d):
  // ensureSchema must DROP all eight legacy row-level tables, not
  // just the three the original row-level sync created. The last two
  // are warehouse-only names — the distinct Postgres public tables
  // of the same name are not warehouse DDL.
  const source = await Deno.readTextFile(
    new URL("../api-v1-analytics/lib/motherduck.ts", import.meta.url),
  );
  const legacy = [
    "full_users",
    "full_listings",
    "events",
    "full_favorites",
    "full_reviews",
    "full_rooms",
    "user_activity_summary",
    "post_activity_daily_stats",
  ];
  for (const table of legacy) {
    assertStringIncludes(source, `"${table}"`);
  }
  assertStringIncludes(source, "DROP TABLE IF EXISTS ${legacy}");
  // The aggregate surface itself must survive the cleanup.
  assertStringIncludes(source, "CREATE TABLE IF NOT EXISTS daily_stats");
  assertStringIncludes(source, "CREATE TABLE IF NOT EXISTS sync_metadata");
  // No legacy table may be (re)created by this module.
  for (const table of legacy) {
    assert(
      !source.includes(`CREATE TABLE IF NOT EXISTS ${table}`),
      `ensureSchema recreates legacy table "${table}"`,
    );
  }
});

Deno.test("analytics function source carries no row-level sync paths", async () => {
  // Source-scan tripwire on data-flow tokens: the export must never read
  // row-level sources or write row-level warehouse tables. (The cleanup
  // DROP list in motherduck.ts names the legacy tables legitimately;
  // INSERT/DELETE INTO/FROM them is what this catches.)
  const files = [
    "../api-v1-analytics/lib/sync.ts",
    "../api-v1-analytics/lib/handlers.ts",
    "../api-v1-analytics/lib/motherduck.ts",
    "../api-v1-analytics/index.ts",
  ];
  const banned = [
    "syncUsers",
    "syncListings",
    "posts_with_location",
    'from("profiles")',
    "INSERT INTO full_",
    "DELETE FROM full_",
    "INSERT INTO events",
  ];
  for (const file of files) {
    const source = await Deno.readTextFile(new URL(file, import.meta.url));
    for (const token of banned) {
      assert(
        !source.includes(token),
        `${file} references removed row-level path "${token}"`,
      );
    }
  }
});
