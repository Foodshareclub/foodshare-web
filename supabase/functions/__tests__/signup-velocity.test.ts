/**
 * Signup velocity tests (T&S playbook P0, OWASP OAT-019).
 *
 * Enforcement lives in the auth.users trigger migration — there is no parallel
 * TS implementation to drift — so these tests pin the CONTRACT between the
 * surfaces that must stay identical:
 *
 * - migration 20261214130000: key prefixes, the 3/hr limit on both dimensions,
 *   gateway_ip precedence, case normalization, the hashed device key, the
 *   fail-closed verdict guard, and the RAISE message;
 * - apple.ts: matches that exact RAISE text to answer 429, and gives
 *   createUser the signup_client identity the trigger keys on;
 * - kong.yml: stamps gateway_ip unconditionally, so the IP key cannot be
 *   rotated by a modified client (client-preferential values stay second).
 *
 * Behavioral cases (limit fires, window resets, rollback, key independence)
 * run against a scratch PostgreSQL 17 in
 * scripts/signup-velocity-postgres.test.ts.
 */

import { assert, assertEquals } from "@std/assert";

const MIGRATION = new URL(
  "../../migrations/20261214130000_signup_velocity_limits.sql",
  import.meta.url,
);
const APPLE = new URL("../api-v1-auth/lib/apple.ts", import.meta.url);
const KONG = new URL("../../../volumes/api/kong.yml", import.meta.url);

const RAISE_MESSAGE = "signup rejected: velocity limit exceeded";

Deno.test("migration: enforces the velocity trigger on auth.users", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  assert(sql.includes("CREATE TRIGGER enforce_signup_velocity"), "trigger missing");
  assert(
    sql.includes("BEFORE INSERT ON auth.users"),
    "trigger must sit on the one boundary every creation path crosses",
  );
  assert(
    sql.includes("SECURITY DEFINER") && sql.includes("SET search_path = ''"),
    "trigger function must be hardened like the disposable trigger",
  );
  // Fires after block_disposable_signup_email (alphabetical order), so a
  // disposable rejection never consumes a velocity slot.
  assert("block_disposable_signup_email" < "enforce_signup_velocity");
});

Deno.test("migration: limits are 3/hr on both dimensions via the bigint overload", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  const ipCheck = sql.match(/check_rate_limit\('signup:ip:' \|\| v_ip, (\d+), (\d+)::bigint/);
  assert(ipCheck !== null, "per-IP check_rate_limit call not found");
  assertEquals(ipCheck![1], "3", "playbook §4 P0 starting ceiling");
  assertEquals(ipCheck![2], "3600000");
  const devCheck = sql.match(/'signup:dev:' \|\| md5\([\s\S]*?\),\s*(\d+),\s*(\d+)::bigint/);
  assert(devCheck !== null, "per-device check_rate_limit call not found");
  assertEquals(devCheck![1], "3");
  assertEquals(devCheck![2], "3600000");
  // The ::bigint cast pins the JSONB sliding-window overload; the legacy
  // (text, int, int) boolean variant is broken for callers (20261101002000).
  // Count actual calls (public.-qualified), not prose mentions.
  const calls = sql.match(/public\.check_rate_limit\(/g) ?? [];
  assertEquals(calls.length, 2, "exactly two rate-limit checks (ip + device)");
  assertEquals(
    (sql.match(/3600000::bigint/g) ?? []).length,
    2,
    "both checks must cast the window to bigint",
  );
});

Deno.test("migration: gateway-stamped IP wins, identity is normalized, device key is hashed", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  // gateway_ip preferred over the client-preferential ip field.
  const precedence = sql.match(
    /coalesce\(\s*NULLIF\(v_client ->> 'gateway_ip', ''\),\s*v_client ->> 'ip'/,
  );
  assert(precedence !== null, "gateway_ip must win over ip");
  // Case/whitespace normalization: a rotated case of the same address (IPv6
  // hex) or a padded string must land in the same bucket.
  assert(/lower\(/.test(sql), "identity must be lowercased before keying");
  assert(/btrim\(/.test(sql), "identity must be trimmed before keying");
  // The raw user agent must never reach rate_limit_entries.
  assert(
    sql.includes("md5(coalesce(v_ua, '') || '|' || coalesce(v_model, ''))"),
    "device key must hash user_agent + device_model",
  );
  assert(!sql.includes("'signup:dev:' || v_ua"), "raw UA must not be keyed");
});

Deno.test("migration: verdict handling fails closed", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  const guards = sql.match(/jsonb_typeof\(v_verdict\) IS DISTINCT FROM 'object'/g) ?? [];
  assertEquals(guards.length, 2, "both checks must guard the verdict shape");
  const allowed = sql.match(/\(v_verdict ->> 'allowed'\)::boolean IS DISTINCT FROM true/g) ?? [];
  assertEquals(allowed.length, 2, "both checks must require allowed=true");
  assert(
    sql.includes(`RAISE EXCEPTION '${RAISE_MESSAGE}'`),
    "rejection message must be the pinned contract string",
  );
});

Deno.test("migration: bounds rate_limit_entries growth with a cleanup cron", async () => {
  const sql = await Deno.readTextFile(MIGRATION);
  assert(
    sql.includes("cron.schedule(") &&
      sql.includes("cleanup_rate_limit_entries(3600000)"),
    "an hourly-window table needs a scheduled cleanup",
  );
});

Deno.test("apple.ts: maps the trigger rejection to 429 and carries the identity", async () => {
  const src = await Deno.readTextFile(APPLE);
  const sql = await Deno.readTextFile(MIGRATION);
  // The matcher is a substring of the migration's RAISE text; both sides must
  // carry the same literal so the mapping cannot silently drift.
  const MATCHER = "velocity limit exceeded";
  const raise = sql.match(/RAISE EXCEPTION '([^']+)'/);
  assert(raise !== null, "migration RAISE text not found");
  assert(
    raise![1].endsWith(MATCHER),
    "apple's matcher must be a suffix of the migration's rejection text",
  );
  assert(
    src.includes(`includes("${MATCHER}")`),
    "apple.ts must match the migration's rejection text",
  );
  assert(src.includes("SIGNUP_VELOCITY_LIMIT"), "429 error code missing");
  assert(/429,/.test(src), "velocity rejections must answer 429");
  // The creation path must give the trigger the identity it keys on.
  assert(src.includes("signup_client:"), "createUser must carry signup_client");
  assert(src.includes('platform: "app"'), "apple sign-ins are app-platform");
  assert(
    src.includes("ctx.clientIp") && src.includes('source: "gateway"'),
    "the IP must be the server-captured connection identity",
  );
  assert(
    src.includes('ctx.request.headers.get("user-agent")'),
    "the device dimension needs the request user agent",
  );
});

Deno.test("kong.yml: the gateway stamps gateway_ip unconditionally", async () => {
  const src = await Deno.readTextFile(KONG);
  const stamp = src.indexOf("client.gateway_ip = ip");
  assert(stamp !== -1, "gateway_ip stamp missing from the pre-function");
  // Unconditional overwrite: no client-sent gateway_ip may win.
  assert(
    /client\.gateway_ip ~= ip/.test(src),
    "stamp must overwrite any client-supplied value",
  );
  // The stamp must run before the early-out on `changed`. The webhook's
  // client.ip merge stays if-missing-only (registration-notification tests
  // pin that behavior); only gateway_ip is stamped unconditionally.
  assert(
    stamp < src.indexOf("if not changed then return end"),
    "stamp must happen before the body rewrite decision",
  );
  assert(
    src.includes('client.ip == ""'),
    "the webhook's client.ip merge must stay if-missing-only",
  );
});
