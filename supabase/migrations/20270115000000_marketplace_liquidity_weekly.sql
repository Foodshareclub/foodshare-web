-- Marketplace liquidity weekly slice: claim rate, time-to-claim, donor
-- retention, repeat rate per ISO week (t_30ad1b96).
--
-- ## Grounding (confirmed against production 2026-12-29, not assumed)
--
-- The sibling spec (docs/MARKETPLACE_LIQUIDITY_METRICS_2026-12-19.md) left the
-- claim binding open. Production confirms: `listings.claimed_at` does not exist
-- (20261223000000 found the same), and the canonical
-- `post_activity_logs.activity_type='arranged'` event has ZERO production rows
-- (`arrange_post()` never fired; 'contacted'/'collected' likewise zero,
-- verified 2026-12-29). The only live claim surface is `public.rooms`:
-- api-v1-chat opens one room per requester x listing when a requester
-- initiates contact. Claim = rooms row.
--
-- Consequence for the sibling signup-week funnel table
-- (metrics.weekly_cohort_retention, 20261223000000): its arranged-based claim
-- counts are structurally zero until that binding is rebased (separate card).
-- This slice is rooms-based and stands alone.
--
-- Axes (one row per ISO week per axis; PK cohort_week x axis):
--   listing : denom = live non-SMOKE listings posted that week;
--             numer = of those, claimed (>=1 non-deleted rooms row);
--             rate  = claim rate; median/p90_to_claim_sec = first-claim
--                     latency seconds (NULL when nothing claimed that week).
--   donor   : denom = donors whose FIRST live-listing week is this week;
--             numer = of those, posted again within W+1..W+N (N =
--                     metrics.marketplace_liquidity_donor_window(),
--                     provisional 4); rate = N-week retention. Immature weeks
--                     (W+N >= current week) read low by construction — the
--                     dashboard may show them; any alerting lane must not
--                     evaluate them.
--   claimer : denom = claimers whose FIRST claim week is this week;
--             numer = of those, claimed again in a strictly later week;
--             rate  = repeat rate.
--
-- Exclusions (aligned with 20261223000000 + the definition doc): soft-deleted
-- profiles, probe/test users (cleanup_probe_registrations email pattern),
-- soft-deleted listings, SMOKE-marked listings, soft-deleted rooms, orphan
-- rooms (post_id NULL or post hard-deleted — the joins drop them).
--
-- Aggregate-only: no identifiers, no PII
-- (docs/ANALYTICS_PII_REVIEW_2026-12-17.md). Baseline recorded 2026-12-29 in
-- the definition doc, with query fingerprints; weekly recorder below keeps the
-- slice fresh.

-- ---------------------------------------------------------------------------
-- 1. Named constant (provisional, t_4733b426 D1 precedent — amend in a
--    migration, never in place).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.marketplace_liquidity_donor_window()
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = ''
AS $$ SELECT 4 $$;

COMMENT ON FUNCTION metrics.marketplace_liquidity_donor_window() IS
  'Donor-retention window N in weeks (W+1..W+N) for metrics.marketplace_liquidity_weekly axis=''donor''. Provisional 4 per docs/MARKETPLACE_LIQUIDITY_METRICS_2026-12-19.md; service_role only.';

REVOKE ALL ON FUNCTION metrics.marketplace_liquidity_donor_window() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.marketplace_liquidity_donor_window() TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The slice table. Aggregate-only.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS metrics.marketplace_liquidity_weekly (
  cohort_week          date        NOT NULL,
  axis                 text        NOT NULL,
  denom                bigint      NOT NULL DEFAULT 0,
  numer                bigint,
  rate                 numeric,
  median_to_claim_sec  numeric,
  p90_to_claim_sec     numeric,
  generated_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cohort_week, axis),
  CHECK (axis IN ('listing', 'donor', 'claimer')),
  CHECK (numer IS NULL OR numer <= denom)
);

COMMENT ON TABLE metrics.marketplace_liquidity_weekly IS
  'Marketplace liquidity weekly slice (t_30ad1b96): one row per ISO week (Monday-start) per axis (listing/donor/claimer). listing: denom=listings posted, numer=claimed (rooms-row claim event), rate=claim rate, median/p90_to_claim_sec=first-claim latency seconds. donor: denom=donors whose first listing week is this week, numer=retained within N weeks, rate=N-week retention (immature weeks read low). claimer: denom=claimers whose first claim week is this week, numer=repeated in a strictly later week, rate=repeat rate. Aggregate-only, no PII. Recomputed weekly by marketplace-liquidity-weekly; counts mature while weeks stay inside the recompute span. service_role only.';

ALTER TABLE metrics.marketplace_liquidity_weekly ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE metrics.marketplace_liquidity_weekly FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE metrics.marketplace_liquidity_weekly TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Compute (one week, three axes). SECURITY INVOKER with search_path pinned
--    to '' and every reference schema-qualified (house pattern, 20261216040000).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.compute_marketplace_liquidity_weekly(p_cohort_week date)
RETURNS TABLE (axis text, denom bigint, numer bigint, rate numeric,
               median_to_claim_sec numeric, p90_to_claim_sec numeric)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
WITH excluded AS (
    -- probe/test users: the cleanup_probe_registrations email pattern
    -- (20261215233000), reused verbatim from 20261223000000.
    SELECT u.id
      FROM auth.users u
     WHERE u.email IS NOT NULL
       AND u.email ~* '^(success\+(notifier-check-|signup-(native-|web-)?capture-)[0-9]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|canary-notify-[0-9]+@foodshare\.club)$'
),
live_listings AS (
    SELECT po.id, po.created_at, po.profile_id
      FROM public.posts po
     WHERE po.deleted_at IS NULL
       AND po.post_name !~ '^SMOKE([^A-Za-z0-9]|$)'
),
listing_axis AS (
    SELECT 'listing'::text                        AS axis,
           count(*)::bigint                       AS denom,
           count(*) FILTER (WHERE first_claim_at IS NOT NULL)::bigint AS numer,
           round(count(*) FILTER (WHERE first_claim_at IS NOT NULL)::numeric
                 / nullif(count(*), 0), 6)        AS rate,
           round(percentile_cont(0.5) WITHIN GROUP (
                   ORDER BY EXTRACT(epoch FROM (first_claim_at - created_at)))
                 FILTER (WHERE first_claim_at IS NOT NULL)::numeric, 1) AS median_sec,
           round(percentile_cont(0.9) WITHIN GROUP (
                   ORDER BY EXTRACT(epoch FROM (first_claim_at - created_at)))
                 FILTER (WHERE first_claim_at IS NOT NULL)::numeric, 1) AS p90_sec
      FROM (SELECT l.id, l.created_at,
                   (SELECT min(r.created_at)
                      FROM public.rooms r
                     WHERE r.post_id = l.id
                       AND r.deleted_at IS NULL) AS first_claim_at
              FROM live_listings l
             WHERE date_trunc('week', l.created_at)::date = p_cohort_week) ll
),
donor_posts AS (
    SELECT lp.profile_id,
           date_trunc('week', lp.created_at)::date AS wk
      FROM live_listings lp
      JOIN public.profiles pr ON pr.id = lp.profile_id AND pr.deleted_at IS NULL
     WHERE NOT EXISTS (SELECT 1 FROM excluded e WHERE e.id = lp.profile_id)
     GROUP BY lp.profile_id, date_trunc('week', lp.created_at)::date
),
donor_axis AS (
    SELECT 'donor'::text                          AS axis,
           count(*)::bigint                       AS denom,
           count(*) FILTER (WHERE retained)::bigint AS numer,
           round(count(*) FILTER (WHERE retained)::numeric
                 / nullif(count(*), 0), 6)        AS rate,
           NULL::numeric                          AS median_sec,
           NULL::numeric                          AS p90_sec
      FROM (SELECT df.profile_id,
                   EXISTS (
                     SELECT 1 FROM donor_posts e
                      WHERE e.profile_id = df.profile_id
                        AND e.wk > df.first_wk
                        AND e.wk <= df.first_wk
                            + metrics.marketplace_liquidity_donor_window() * interval '1 week'
                   ) AS retained
              FROM (SELECT profile_id, min(wk) AS first_wk
                      FROM donor_posts GROUP BY profile_id) df
             WHERE df.first_wk = p_cohort_week) d
),
claimer_claims AS (
    SELECT r.requester AS claimer,
           date_trunc('week', r.created_at)::date AS wk
      FROM public.rooms r
      JOIN live_listings lp ON lp.id = r.post_id
      JOIN public.profiles pr ON pr.id = r.requester AND pr.deleted_at IS NULL
     WHERE r.deleted_at IS NULL
       AND r.post_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM excluded e WHERE e.id = r.requester)
),
claimer_axis AS (
    SELECT 'claimer'::text                        AS axis,
           count(*)::bigint                       AS denom,
           count(*) FILTER (WHERE repeated)::bigint AS numer,
           round(count(*) FILTER (WHERE repeated)::numeric
                 / nullif(count(*), 0), 6)        AS rate,
           NULL::numeric                          AS median_sec,
           NULL::numeric                          AS p90_sec
      FROM (SELECT cf.claimer,
                   EXISTS (
                     SELECT 1 FROM claimer_claims c2
                      WHERE c2.claimer = cf.claimer
                        AND c2.wk > cf.first_wk
                   ) AS repeated
              FROM (SELECT claimer, min(wk) AS first_wk
                      FROM claimer_claims GROUP BY claimer) cf
             WHERE cf.first_wk = p_cohort_week) c
)
SELECT axis, denom, numer, rate, median_sec, p90_sec FROM listing_axis
UNION ALL
SELECT axis, denom, numer, rate, median_sec, p90_sec FROM donor_axis
UNION ALL
SELECT axis, denom, numer, rate, median_sec, p90_sec FROM claimer_axis;
$$;

COMMENT ON FUNCTION metrics.compute_marketplace_liquidity_weekly(date) IS
  'One ISO week''s marketplace-liquidity counts for all three axes (listing/donor/claimer). Claim = rooms row (the arranged/contacted/collected activity logs have zero production rows). Probe users, soft-deleted profiles, soft-deleted/taken-down + SMOKE listings and soft-deleted/orphan rooms excluded. Aggregate only. service_role only.';

REVOKE ALL ON FUNCTION metrics.compute_marketplace_liquidity_weekly(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.compute_marketplace_liquidity_weekly(date) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Full recompute + upsert (idempotent; every week from the first live
--    listing week through the current week, three axes each).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.record_marketplace_liquidity()
RETURNS integer
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
WITH weeks AS (
    SELECT generate_series(
             date_trunc('week', (SELECT min(created_at) FROM public.posts
                                  WHERE deleted_at IS NULL))::date,
             date_trunc('week', now())::date,
             interval '1 week'
           )::date AS cohort_week
),
ins AS (
    INSERT INTO metrics.marketplace_liquidity_weekly
        (cohort_week, axis, denom, numer, rate,
         median_to_claim_sec, p90_to_claim_sec, generated_at)
    SELECT w.cohort_week, c.axis, c.denom, c.numer, c.rate,
           c.median_to_claim_sec, c.p90_to_claim_sec, now()
      FROM weeks w
      CROSS JOIN LATERAL metrics.compute_marketplace_liquidity_weekly(w.cohort_week) c
    ON CONFLICT (cohort_week, axis) DO UPDATE
      SET denom               = EXCLUDED.denom,
          numer               = EXCLUDED.numer,
          rate                = EXCLUDED.rate,
          median_to_claim_sec = EXCLUDED.median_to_claim_sec,
          p90_to_claim_sec    = EXCLUDED.p90_to_claim_sec,
          generated_at        = now()
    RETURNING 1
)
SELECT count(*) FROM ins;
$$;

COMMENT ON FUNCTION metrics.record_marketplace_liquidity() IS
  'Full recompute of every ISO week from the first live-listing week through the current week (three axes each), upserted in place. Idempotent. Run by the weekly pg_cron job (marketplace-liquidity-weekly, Mon 05:30). service_role only.';

REVOKE ALL ON FUNCTION metrics.record_marketplace_liquidity() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.record_marketplace_liquidity() TO service_role;

-- ---------------------------------------------------------------------------
-- 5. PostgREST read wrapper (public schema — production PGRST_DB_SCHEMAS is
--    pinned to public,storage,graphql_public; thin SECURITY INVOKER delegate
--    mirroring 20270108000000 exactly, no new privilege surface).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_marketplace_liquidity_weekly(
  p_axis text DEFAULT NULL, p_limit integer DEFAULT 26)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
SELECT COALESCE(
  jsonb_agg(
    jsonb_build_object(
      'cohort_week', t.cohort_week,
      'axis', t.axis,
      'denom', t.denom,
      'numer', t.numer,
      'rate', t.rate,
      'median_to_claim_sec', t.median_to_claim_sec,
      'p90_to_claim_sec', t.p90_to_claim_sec,
      'generated_at', t.generated_at
    ) ORDER BY t.cohort_week DESC, t.axis
  ),
  '[]'::jsonb
)
FROM (
  SELECT cohort_week, axis, denom, numer, rate,
         median_to_claim_sec, p90_to_claim_sec, generated_at
    FROM metrics.marketplace_liquidity_weekly
   WHERE (p_axis IS NULL OR axis = p_axis)
   ORDER BY cohort_week DESC, axis
   LIMIT p_limit
) t;
$$;

COMMENT ON FUNCTION public.get_marketplace_liquidity_weekly(text, integer) IS
  'PostgREST delegate for metrics.marketplace_liquidity_weekly reads (t_30ad1b96): jsonb array ordered cohort_week DESC, optional axis filter (listing/donor/claimer), empty table yields []. service_role-only; the metrics schema is not in PGRST_DB_SCHEMAS on the serving host.';

REVOKE ALL ON FUNCTION public.get_marketplace_liquidity_weekly(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_marketplace_liquidity_weekly(text, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 6. Weekly recorder (house idempotent-schedule idiom, 20261215080000).
--    Pure SQL housekeeping — pg_cron-direct per rule 16; target and schedule
--    land in the same migration per rule 17.
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'marketplace-liquidity-weekly'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'marketplace-liquidity-weekly',
            '30 5 * * 1',
            $cron$SELECT metrics.record_marketplace_liquidity();$cron$
        );
    END IF;
END;
$$;

-- Initial populate so the dashboard has history from day one (idempotent full
-- recompute; a no-op shape on an empty corpus).
SELECT metrics.record_marketplace_liquidity();

-- ---------------------------------------------------------------------------
-- 7. Verification (house pattern, 20261222000000).
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_tableExists boolean;
  v_rlsEnabled boolean;
  v_policies integer;
  v_cronJobs integer;
  v_wrapperGrants integer;
  v_constGrants integer;
BEGIN
  SELECT count(*) > 0 INTO v_tableExists
  FROM pg_tables
  WHERE schemaname = 'metrics' AND tablename = 'marketplace_liquidity_weekly';
  IF NOT v_tableExists THEN
    RAISE EXCEPTION 'liquidity migration: metrics.marketplace_liquidity_weekly missing';
  END IF;

  SELECT relrowsecurity INTO v_rlsEnabled
  FROM pg_class
  WHERE oid = 'metrics.marketplace_liquidity_weekly'::regclass;
  IF NOT v_rlsEnabled THEN
    RAISE EXCEPTION 'liquidity migration: marketplace_liquidity_weekly RLS not enabled';
  END IF;

  SELECT count(*) INTO v_policies
  FROM pg_policies
  WHERE schemaname = 'metrics' AND tablename = 'marketplace_liquidity_weekly';
  IF v_policies <> 0 THEN
    RAISE EXCEPTION 'liquidity migration: expected zero RLS policies on marketplace_liquidity_weekly, found %', v_policies;
  END IF;

  SELECT count(*) INTO v_cronJobs
  FROM cron.job
  WHERE jobname = 'marketplace-liquidity-weekly';
  IF v_cronJobs <> 1 THEN
    RAISE EXCEPTION 'liquidity migration: expected 1 marketplace-liquidity-weekly cron job, found %', v_cronJobs;
  END IF;

  SELECT count(*) INTO v_wrapperGrants
  FROM information_schema.routine_privileges
  WHERE routine_schema = 'public'
    AND routine_name = 'get_marketplace_liquidity_weekly'
    AND grantee = 'service_role'
    AND privilege_type = 'EXECUTE';
  IF v_wrapperGrants <> 1 THEN
    RAISE EXCEPTION 'liquidity migration: get_marketplace_liquidity_weekly missing service_role EXECUTE grant';
  END IF;

  SELECT count(*) INTO v_constGrants
  FROM information_schema.routine_privileges
  WHERE routine_schema = 'metrics'
    AND routine_name = 'marketplace_liquidity_donor_window'
    AND grantee = 'service_role'
    AND privilege_type = 'EXECUTE';
  IF v_constGrants <> 1 THEN
    RAISE EXCEPTION 'liquidity migration: marketplace_liquidity_donor_window missing service_role EXECUTE grant';
  END IF;
END;
$$;