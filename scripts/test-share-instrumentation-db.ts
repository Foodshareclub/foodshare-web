/**
 * Database contract for share instrumentation (card t_56ccb0ae).
 *
 * Proves the client-side emit shape of `src/lib/analytics/share-instrumentation.ts`
 * lands in `public.user_events` on a real PostgreSQL 17 with the estate's exact
 * table shape:
 *
 *   - the baseline's `user_events` parent DDL (verbatim from the vendored
 *     mirror, 20260128195318_baseline.sql),
 *   - the real partition migration 20261218020000_user_events_monthly_partitions.sql
 *     applied unmodified (builder function + backfill; the pg_cron block is
 *     guarded and no-ops without the extension),
 *   - the estate's -08-anchored monthly tiling via the builder's defaults,
 *   - the gotrue `auth.uid()` claim contract (request.jwt.claims ->> sub).
 *
 * Checks, self-asserting in TypeScript (fail = non-zero exit):
 *   1. `share_initiated` and `share_completed` insert as `authenticated`
 *      through the parent table and land in the current -08 month's partition,
 *      with the exact event_type names and jsonb key sets from the plan
 *      taxonomy (payloads built by the REAL buildShareEventData, not copies).
 *   2. `ref` rides in the payload only when a code exists.
 *   3. RLS owner-insert: a different `authenticated` caller inserting another
 *      user's row is rejected (row-level security).
 *   4. Owner-read isolation: each caller sees only their own rows.
 *
 * The consent-withdrawn "emits nothing" half of the acceptance is client-side
 * (hasAnalyticsConsent gate) and is proven by the unit suite
 * src/__tests__/lib/analytics/share-instrumentation.test.ts.
 *
 * ```sh
 * bun run test:share-instrumentation:db
 * ```
 */
import { expect } from "bun:test";
import { resolve } from "bun:path";
import { buildShareEventData } from "../src/lib/analytics/share-instrumentation";
import { withDisposablePostgres } from "./disposable-postgres";

const PARTITION_MIGRATION = resolve(
  import.meta.dir,
  "../supabase/migrations/20261218020000_user_events_monthly_partitions.sql",
);

// Verbatim parent DDL from the vendored mirror baseline (20260128195318).
// Kept inline (not a corpus replay) because the web repo mirrors migrations
// but carries no oracle applier; the partition migration IS applied as a file.
const USER_EVENTS_DDL = `
CREATE TABLE public.user_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    event_type text NOT NULL,
    event_data jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
)
PARTITION BY RANGE (created_at);
ALTER TABLE public.user_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Users can insert own events" ON public.user_events FOR INSERT TO authenticated WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));
CREATE POLICY "Users can view own events" ON public.user_events FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));
`;

// gotrue-compatible claim reader: the estate's policies call auth.uid(), and
// PostgREST sets request.jwt.claims per request. The contract sets the same GUC.
const AUTH_UID_STUB = `
CREATE SCHEMA IF NOT EXISTS auth;
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;
`;

const ROLES = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT USAGE ON SCHEMA auth TO authenticated;
`;

// Applied after every table (including partitions) exists, so the grants
// cover the full tiling.
const TABLE_GRANTS = `
GRANT INSERT, SELECT ON ALL TABLES IN SCHEMA public TO authenticated;
`;

const USER_A = "11111111-1111-4111-8111-111111111111";
const USER_B = "22222222-2222-4222-8222-222222222222";

// Payloads built by the shipping code path — the contract pins the real
// buildShareEventData output, not a hand-copied duplicate.
const initiatedPayload = buildShareEventData({
  target: { targetType: "post", targetId: "42" },
  channelHint: "clipboard",
  ref: "ABC123xyz",
});
const completedPayload = buildShareEventData({
  target: { targetType: "challenge", targetId: "7" },
  channel: "whatsapp",
  ref: "ABC123xyz",
});
const completedNoRefPayload = buildShareEventData({
  target: { targetType: "post", targetId: "99" },
  channel: "native",
});

function asUser(userId: string, statements: string | string[]): string {
  const lines = Array.isArray(statements) ? statements : [statements];
  return [
    // DO block: sets the claim without echoing a row into -t -A output.
    `DO $$ BEGIN PERFORM set_config('request.jwt.claims', '{"sub":"${userId}"}', false); END $$;`,
    "SET ROLE authenticated;",
    ...lines,
    "RESET ROLE;",
  ].join("\n");
}

let checks = 0;
function ok(label: string, detail = ""): void {
  checks++;
  console.log(`ok ${checks} — ${label}${detail ? ` (${detail})` : ""}`);
}

const partitionMigrationSql = await Bun.file(PARTITION_MIGRATION).text();

await withDisposablePostgres(async (sql) => {
  await sql(
    [
      AUTH_UID_STUB,
      ROLES,
      USER_EVENTS_DDL,
      // The estate's real partition builder + backfill, applied unmodified.
      partitionMigrationSql,
      // Tile the current -08 month (and the builder's two-month slack) so the
      // contract never depends on the backfill window covering today.
      "SELECT public.ensure_user_events_partitions();",
      TABLE_GRANTS,
    ].join("\n"),
  );
  ok("user_events shape applied (baseline DDL + real partition migration + current tiling)");

  // 1. Both events land through the parent table as their owner.
  // ON_ERROR_STOP makes any insert failure throw; a clean return IS the proof
  // (psql -t -A echoes the set_config SELECT, so there is no empty-output check).
  await sql(
    asUser(
      USER_A,
      [
        `INSERT INTO public.user_events (user_id, event_type, event_data) VALUES ('${USER_A}', 'share_initiated', '${JSON.stringify(initiatedPayload)}'::jsonb);`,
        `INSERT INTO public.user_events (user_id, event_type, event_data) VALUES ('${USER_A}', 'share_completed', '${JSON.stringify(completedPayload)}'::jsonb);`,
        `INSERT INTO public.user_events (user_id, event_type, event_data) VALUES ('${USER_A}', 'share_completed', '${JSON.stringify(completedNoRefPayload)}'::jsonb);`,
      ].join("\n"),
    ),
  );
  ok("share_initiated + share_completed (with and without ref) insert as authenticated owner");

  // Landing spot: the current -08 month's partition, via the parent's tiling.
  const expectedPartition = await sql(
    `SELECT 'user_events_' || to_char(date_trunc('month', (now() AT TIME ZONE 'UTC') - interval '8 hours'), 'YYYY_MM');`,
  );
  const landed = await sql(
    `SELECT tableoid::regclass::text FROM public.user_events WHERE user_id = '${USER_A}' ORDER BY created_at LIMIT 1;`,
  );
  expect(landed).toBe(expectedPartition.trim());
  ok("rows route to the current -08 month partition", landed.trim());

  // Exact event_type names + jsonb key sets from the plan taxonomy.
  const types = await sql(
    `SELECT event_type FROM public.user_events WHERE user_id = '${USER_A}' ORDER BY event_type, created_at;`,
  );
  expect(types).toBe("share_completed\nshare_completed\nshare_initiated");
  ok("event_type values are exactly share_initiated / share_completed");

  const initiatedKeys = await sql(
    `SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys((SELECT event_data FROM public.user_events WHERE user_id = '${USER_A}' AND event_type = 'share_initiated' LIMIT 1)) k;`,
  );
  expect(initiatedKeys.trim()).toBe("channel_hint,ref,target_id,target_type,variant");
  ok("share_initiated payload keys match the plan taxonomy", initiatedKeys.trim());

  const completedKeys = await sql(
    `SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys((SELECT event_data FROM public.user_events WHERE user_id = '${USER_A}' AND event_type = 'share_completed' AND event_data ? 'channel' AND event_data ? 'ref' LIMIT 1)) k;`,
  );
  expect(completedKeys.trim()).toBe("channel,ref,target_id,target_type,variant");
  ok("share_completed payload keys match the plan taxonomy", completedKeys.trim());

  const noRefKeys = await sql(
    `SELECT string_agg(k, ',' ORDER BY k) FROM jsonb_object_keys((SELECT event_data FROM public.user_events WHERE user_id = '${USER_A}' AND event_type = 'share_completed' AND NOT (event_data ? 'ref') LIMIT 1)) k;`,
  );
  expect(noRefKeys.trim()).toBe("channel,target_id,target_type,variant");
  ok("ref is absent from the payload when no code exists", noRefKeys.trim());

  const variant = await sql(
    `SELECT DISTINCT event_data->>'variant' FROM public.user_events WHERE user_id = '${USER_A}';`,
  );
  expect(variant.trim()).toBe("default");
  ok("every row carries variant=default");

  // 2. RLS owner-insert: user B cannot insert for user A.
  let rejected = false;
  try {
    await sql(
      asUser(
        USER_B,
        [
          `INSERT INTO public.user_events (user_id, event_type, event_data) VALUES ('${USER_A}', 'share_initiated', '{}'::jsonb);`,
        ].join("\n"),
      ),
    );
  } catch (error) {
    rejected = /row-level security/i.test(String(error));
  }
  expect(rejected).toBe(true);
  ok("RLS rejects a cross-user insert (row-level security)");

  // 3. Owner-read isolation.
  const aSees = (await sql(asUser(USER_A, "SELECT count(*) FROM public.user_events;"))).trim();
  expect(aSees).toBe("3");
  ok("owner reads see only their own rows", `A sees ${aSees}`);

  const bSees = (await sql(asUser(USER_B, "SELECT count(*) FROM public.user_events;"))).trim();
  expect(bSees).toBe("0");
  ok("the other caller reads zero rows", `B sees ${bSees}`);

  console.log(`\n${checks}/${checks} share instrumentation DB contract checks passed.`);
});
