/**
 * Aggregate-only warehouse ruling — web-side tripwire (card t_072792c8).
 *
 * The 2026-12-22 aggregate-only ruling (t_f970a9f9) forbids pushing
 * row-level data to the MotherDuck third-party warehouse absent a DPA +
 * access gating. The web admin row-level writer
 * (src/app/actions/analytics-sync.ts + src/app/admin/analytics/sync/page.tsx)
 * was removed: the aggregate `daily_stats` sync is backend-lane only
 * (pg_cron `analytics-warehouse-export-daily` -> api-v1-analytics).
 *
 * These tests are the regression tripwire, mirroring the backend's
 * supabase/functions/__tests__/analytics-aggregate-only.test.ts: web server
 * code must not recreate a MotherDuck writer, and a guard that has never
 * been shown to fire is proven to fire here (positive control) and not to
 * overreach on the read-only analytics reader (negative control).
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

const REPO_ROOT = join(import.meta.dir, "..", "..");

/** Row-level tables the removed writer created/filled (ruling evidence). */
const ROW_LEVEL_TABLES = [
  "user_activity_summary",
  "post_activity_daily_stats",
  "analytics_user_activity",
  "analytics_post_activity",
] as const;

/**
 * Precise SQL write shapes targeting a row-level table. Scoped to SQL verbs
 * so Supabase-side `.from("<staging table>")` reads (e.g.
 * src/lib/data/post-activity.ts) are never caught by shape alone.
 */
const WRITE_SHAPES = ROW_LEVEL_TABLES.map(
  (table) =>
    new RegExp(
      `\\b(?:INSERT\\s+(?:OR\\s+\\w+\\s+)?INTO|CREATE\\s+TABLE(?:\\s+IF\\s+NOT\\s+EXISTS)?|DELETE\\s+FROM|DROP\\s+TABLE(?:\\s+IF\\s+EXISTS)?)\\s+"?\`?${table}\\b`,
      "i",
    ),
);

function collectSources(dir: string, out: Map<string, string>): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      // The tripwire's own fixtures live in __tests__; src/wasm is generated.
      if (entry.name === "__tests__" || entry.name === "wasm" || entry.name === "node_modules") continue;
      collectSources(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      out.set(full.slice(REPO_ROOT.length + 1), readFileSync(full, "utf8"));
    }
  }
}

/**
 * Scan sources for a MotherDuck writer: a file that mentions motherduck and
 * carries a row-level write shape or the writer's incremental-sync marker.
 * Read-only MotherDuck files (the analytics-ai reader, the disabled service
 * stub, config) are not writers and must not trip this.
 */
function findRowLevelWrites(sources: Map<string, string>): string[] {
  const violations: string[] = [];
  for (const [rel, source] of sources) {
    if (!/motherduck/i.test(source)) continue;
    for (const shape of WRITE_SHAPES) {
      const match = source.match(shape);
      if (match) violations.push(`${rel}: row-level warehouse write \`${match[0].trim()}\``);
    }
    if (source.includes("synced_to_motherduck")) {
      violations.push(`${rel}: writer bookkeeping column \`synced_to_motherduck\``);
    }
  }
  return violations;
}

function scanWebServerCode(): Map<string, string> {
  const sources = new Map<string, string>();
  collectSources(join(REPO_ROOT, "src"), sources);
  collectSources(join(REPO_ROOT, "scripts"), sources);
  return sources;
}

describe("analytics aggregate-only tripwire (web)", () => {
  test("web server code carries no row-level MotherDuck writer", () => {
    expect(findRowLevelWrites(scanWebServerCode())).toEqual([]);
  });

  test("the removed admin sync paths stay removed", () => {
    expect(existsSync(join(REPO_ROOT, "src/app/actions/analytics-sync.ts"))).toBe(false);
    expect(existsSync(join(REPO_ROOT, "src/app/admin/analytics/sync/page.tsx"))).toBe(false);
  });

  test("tripwire fires on a re-introduced row-level writer", () => {
    // Positive control: the removed writer's shape, verbatim in miniature.
    const fixture = new Map<string, string>([
      [
        "src/app/actions/analytics-sync.ts",
        [
          "const token = await getMotherDuckToken();",
          "await executeMotherDuckSQL(",
          "  `CREATE TABLE IF NOT EXISTS user_activity_summary (user_id VARCHAR PRIMARY KEY);`,",
          ");",
          "await executeMotherDuckSQL(",
          "  `INSERT OR REPLACE INTO user_activity_summary VALUES (${userId}, ${count});`,",
          ");",
          'await supabase.from("analytics_daily_stats").update({ synced_to_motherduck: true });',
        ].join("\n"),
      ],
    ]);
    const violations = findRowLevelWrites(fixture);
    expect(violations.length).toBeGreaterThanOrEqual(2);
    expect(violations.some((v) => v.includes("user_activity_summary"))).toBe(true);
    expect(violations.some((v) => v.includes("synced_to_motherduck"))).toBe(true);
  });

  test("tripwire does not overreach on the read-only analytics reader", () => {
    // Negative control: analytics-ai.ts idioms — a blocklist regex containing
    // write verbs, a schema prompt mentioning user_id, SELECT-only queries.
    const fixture = new Map<string, string>([
      [
        "src/app/actions/analytics-ai.ts",
        [
          "// SQL safety: blocked keywords for LLM-generated queries",
          "const SQL_BLOCKLIST = /\\b(DROP|DELETE|INSERT|UPDATE|ALTER|TRUNCATE|CREATE|GRANT|REVOKE)\\b/i;",
          'const MOTHERDUCK_API = "https://api.motherduck.com/v1/sql";',
          'const schema = "events (id, event_name, user_id, properties, timestamp)";',
          'const q = "SELECT count(distinct user_id) as active_users FROM daily_stats";',
        ].join("\n"),
      ],
    ]);
    expect(findRowLevelWrites(fixture)).toEqual([]);
  });
});
