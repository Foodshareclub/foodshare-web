-- Weekly cohort retention: signup → first claim → repeat, per ISO signup week
-- and signup-platform channel, with a retention-drop alert state (t_4c54a967,
-- implements t_c789edb1).
--
-- ## Grounding (real columns, not the card's assumption)
--
-- The card named `listings.claimed_at`; no such column exists anywhere in the
-- corpus (the sibling spec t_30ad1b96 flagged the binding as unvalidated, and
-- the corpus confirms it). The canonical claim event is
-- `post_activity_logs.activity_type = 'arranged'` — the server-side writer is
-- `arrange_post()` (baseline:544/577), the same event the tier-1 phone gate
-- records (20261219221000). `actor_id` on those rows is the requester, i.e.
-- the claimer; `created_at` is the claim time. The funnel therefore reads:
--
--   signup  = public.profiles.created_time (ISO week, Monday-start)
--   claim   = post_activity_logs 'arranged' rows by the cohort user on a live,
--             non-SMOKE listing (orphaned rows — post hard-deleted, post_id
--             NULL — cannot be verified as non-test and are excluded)
--   repeat  = a second such claim
--
-- Channel: there is no acquisition-channel column in the corpus (the only
-- `channel` hits are the notification-preferences enum). The minimal non-PII
-- dimension is the platform bucket derived from the Kong-captured
-- `signup_client` metadata (user_agent + device_model): ios / android / web /
-- unknown. Buckets only — no UA strings, no device models, no identifiers are
-- stored or returned (docs/ANALYTICS_PII_REVIEW_2026-12-17.md rev 2:
-- aggregate-only).
--
-- Exclusions (aligned with docs/MARKETPLACE_LIQUIDITY_METRICS_2026-12-19.md):
-- probe/test users (the cleanup_probe_registrations email pattern,
-- 20261215233000), soft-deleted profiles, soft-deleted (taken-down) and
-- SMOKE-marked listings.
--
-- Divergence from the sibling spec, stated per the card: this card's repeat
-- metric counts a second+ claim within the SIGNUP-week cohort (the sibling's
-- repeat rate is over claimer-week cohorts), and this table adds the
-- channel-split dimension. Where they differ, this definition governs the
-- cohort table.
--
-- No baseline numbers are recorded here — production analytics baselines are
-- the operator/estate-runner lane (sibling spec, "Baseline + data access").

-- ---------------------------------------------------------------------------
-- 1. Named constants (provisional, t_4733b426 D1 precedent — amend in a
--    migration, never in place; rationale in
--    docs/COHORT_RETENTION_METHODOLOGY_2026-12-20.md).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.cohort_retention_min_cohort()
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = ''
AS $$ SELECT 5 $$;

COMMENT ON FUNCTION metrics.cohort_retention_min_cohort() IS
  'Provisional minimum cohort size (signups) before a week is evaluable for the retention-drop alert. Below it, rates are noise on a small estate. service_role only.';

CREATE OR REPLACE FUNCTION metrics.cohort_retention_drop_threshold()
RETURNS numeric
LANGUAGE sql
STABLE
SET search_path = ''
AS $$ SELECT 0.50 $$;

COMMENT ON FUNCTION metrics.cohort_retention_drop_threshold() IS
  'Provisional relative drop that fires the retention-drop alert: latest evaluable week''s first-claim rate below (1 - 0.50) x the trailing baseline mean. service_role only.';

CREATE OR REPLACE FUNCTION metrics.cohort_retention_baseline_weeks()
RETURNS integer
LANGUAGE sql
STABLE
SET search_path = ''
AS $$ SELECT 4 $$;

COMMENT ON FUNCTION metrics.cohort_retention_baseline_weeks() IS
  'Number of prior evaluable weeks averaged into the retention-drop baseline. service_role only.';

REVOKE ALL ON FUNCTION metrics.cohort_retention_min_cohort() FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.cohort_retention_drop_threshold() FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.cohort_retention_baseline_weeks() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.cohort_retention_min_cohort() TO service_role;
GRANT EXECUTE ON FUNCTION metrics.cohort_retention_drop_threshold() TO service_role;
GRANT EXECUTE ON FUNCTION metrics.cohort_retention_baseline_weeks() TO service_role;

-- ---------------------------------------------------------------------------
-- 2. The cohort table. Aggregate-only: counts per (ISO signup week, channel
--    platform bucket). No identifiers, no raw UA/device strings.
--
--    channel 'all' is the cross-channel sum for the same week — the row the
--    alert and the dashboard read; it is not a sixth channel.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS metrics.weekly_cohort_retention (
  cohort_week   date    NOT NULL,
  channel       text    NOT NULL,
  signups       bigint  NOT NULL DEFAULT 0,
  first_claims  bigint  NOT NULL DEFAULT 0,
  repeat_claims bigint  NOT NULL DEFAULT 0,
  generated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cohort_week, channel),
  CHECK (channel IN ('ios', 'android', 'web', 'unknown', 'all')),
  CHECK (first_claims <= signups),
  CHECK (repeat_claims <= first_claims)
);

COMMENT ON TABLE metrics.weekly_cohort_retention IS
  'Weekly signup→first-claim→repeat funnel per ISO signup week (Monday-start) and signup-platform channel (ios/android/web/unknown, plus the ''all'' cross-channel row). Aggregates only — no ids, no contact details, no raw UA/device strings. Recomputed weekly by cohort-retention-weekly; counts mature for ~12 weeks after the cohort week, then freeze at the last recompute (generated_at). service_role only.';

ALTER TABLE metrics.weekly_cohort_retention ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE metrics.weekly_cohort_retention FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE metrics.weekly_cohort_retention TO service_role;

-- ---------------------------------------------------------------------------
-- 3. Compute + record.
--
--    Functions are SECURITY INVOKER (service_role/cron carry the privileges;
--    no definer surface to audit) with search_path pinned to '' and every
--    reference schema-qualified (house pattern, 20261216040000).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION metrics.compute_weekly_cohort_retention(p_cohort_week date)
RETURNS TABLE (channel text, signups bigint, first_claims bigint, repeat_claims bigint)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
WITH cohort AS (
    SELECT p.id,
           u.raw_user_meta_data -> 'signup_client' AS sc
    FROM public.profiles p
    JOIN auth.users u ON u.id = p.id
    WHERE p.deleted_at IS NULL
      AND date_trunc('week', p.created_time)::date = p_cohort_week
      -- probe/test users: the cleanup_probe_registrations pattern
      -- (20261215233000). Ghost auth rows (no email) are kept only when the
      -- profile survives; probe emails are excluded here.
      AND (u.email IS NULL OR u.email !~* '^(success\+(notifier-check-|signup-(native-|web-)?capture-)[0-9]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|canary-notify-[0-9]+@foodshare\.club)$')
),
claims AS (
    SELECT c.id,
           count(pal.id) AS n_claims
    FROM cohort c
    LEFT JOIN public.post_activity_logs pal
      ON pal.actor_id = c.id
     AND pal.activity_type = 'arranged'::public.post_activity_type
     AND pal.post_id IS NOT NULL
     -- taken-down (soft-deleted) and SMOKE test listings excluded; the
     -- EXISTS also drops orphaned rows whose post was hard-deleted.
     AND EXISTS (
       SELECT 1 FROM public.posts po
       WHERE po.id = pal.post_id
         AND po.deleted_at IS NULL
         AND po.post_name !~ '^SMOKE([^A-Za-z0-9]|$)'
     )
    GROUP BY c.id
),
bucketed AS (
    SELECT CASE
             WHEN c.sc IS NULL THEN 'unknown'
             WHEN COALESCE(c.sc ->> 'user_agent', '') || ' ' ||
                  COALESCE(c.sc ->> 'device_model', '') ~* 'iphone|ipad|ios' THEN 'ios'
             WHEN COALESCE(c.sc ->> 'user_agent', '') || ' ' ||
                  COALESCE(c.sc ->> 'device_model', '') ~* 'android' THEN 'android'
             ELSE 'web'
           END AS channel,
           (COALESCE(cl.n_claims, 0) >= 1) AS has_first,
           (COALESCE(cl.n_claims, 0) >= 2) AS has_repeat
    FROM cohort c
    JOIN claims cl ON cl.id = c.id
)
SELECT channel,
       count(*)                        AS signups,
       count(*) FILTER (WHERE has_first)  AS first_claims,
       count(*) FILTER (WHERE has_repeat) AS repeat_claims
FROM bucketed
GROUP BY channel
UNION ALL
SELECT 'all'::text,
       count(*),
       count(*) FILTER (WHERE has_first),
       count(*) FILTER (WHERE has_repeat)
FROM bucketed;
$$;

COMMENT ON FUNCTION metrics.compute_weekly_cohort_retention(date) IS
  'One ISO signup week''s signup→first-claim→repeat counts per platform channel plus the ''all'' row. Claim = post_activity_logs ''arranged'' on a live, non-SMOKE listing (the corpus has no listings.claimed_at); probe users, soft-deleted profiles and taken-down listings excluded. Aggregates only. service_role only.';

CREATE OR REPLACE FUNCTION metrics.record_weekly_cohorts()
RETURNS integer
LANGUAGE sql
VOLATILE
SET search_path = ''
AS $$
WITH weeks AS (
    SELECT generate_series(
             date_trunc('week', (SELECT min(created_time) FROM public.profiles
                                 WHERE deleted_at IS NULL))::date,
             date_trunc('week', now())::date,
             interval '1 week'
           )::date AS cohort_week
),
ins AS (
    INSERT INTO metrics.weekly_cohort_retention
        (cohort_week, channel, signups, first_claims, repeat_claims, generated_at)
    SELECT w.cohort_week, c.channel, c.signups, c.first_claims, c.repeat_claims, now()
    FROM weeks w
    CROSS JOIN LATERAL metrics.compute_weekly_cohort_retention(w.cohort_week) c
    ON CONFLICT (cohort_week, channel) DO UPDATE
      SET signups       = EXCLUDED.signups,
          first_claims  = EXCLUDED.first_claims,
          repeat_claims = EXCLUDED.repeat_claims,
          generated_at  = now()
    RETURNING 1
)
SELECT count(*) FROM ins;
$$;

COMMENT ON FUNCTION metrics.record_weekly_cohorts() IS
  'Full recompute of every ISO week that has at least one signup (min profile created_time week through the current week), upserted in place. Counts are as-of generated_at: they mature while weeks stay inside the recompute span, so the table never freezes stale cohort numbers. Idempotent. Run by the weekly pg_cron job (cohort-retention-weekly, Mon 05:15). service_role only.';

REVOKE ALL ON FUNCTION metrics.compute_weekly_cohort_retention(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION metrics.record_weekly_cohorts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION metrics.compute_weekly_cohort_retention(date) TO service_role;
GRANT EXECUTE ON FUNCTION metrics.record_weekly_cohorts() TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Alert-state RPC (public schema — production PostgREST exposure is pinned
--    to public,storage,graphql_public, so a direct metrics read from the edge
--    check runner would fail PGRST106; house pattern, 20261217121000).
--
--    Returns ONE row when the retention-drop state is evaluable, zero rows
--    otherwise (no evaluable week, no baseline, or the latest evaluable week
--    is older than two weeks — a stale table must go silent, not page on its
--    own outage). The edge check applies the drop threshold.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cohort_retention_drop_state(p_min_cohort integer)
RETURNS TABLE (
  cohort_week      date,
  signups          bigint,
  first_claims     bigint,
  first_claim_rate numeric,
  baseline_rate    numeric,
  baseline_weeks   integer,
  min_cohort       integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
WITH eligible AS (
    SELECT cohort_week, signups, first_claims,
           round(first_claims::numeric / signups, 4) AS rate
    FROM metrics.weekly_cohort_retention
    WHERE channel = 'all'
      AND signups >= p_min_cohort
      -- complete weeks only: the in-progress week is still accruing both
      -- signups and claims, so its rate is structurally depressed and must
      -- never be the evaluated week (the dashboard may read it; the alert
      -- may not).
      AND cohort_week < date_trunc('week', now())::date
),
ranked AS (
    SELECT e.*, row_number() OVER (ORDER BY cohort_week DESC) AS rn
    FROM eligible e
),
latest AS (
    SELECT * FROM ranked
    WHERE rn = 1
      -- staleness guard: the weekly recorder must have landed a recent
      -- complete week — a stale table goes silent instead of paging on its
      -- own outage.
      AND cohort_week >= (date_trunc('week', now()) - interval '2 weeks')::date
),
baseline AS (
    SELECT avg(rate) AS mean_rate, count(*) AS n_weeks
    FROM ranked
    WHERE rn BETWEEN 2 AND 1 + metrics.cohort_retention_baseline_weeks()
)
SELECT l.cohort_week, l.signups, l.first_claims, l.rate,
       b.mean_rate, b.n_weeks, p_min_cohort
FROM latest l
CROSS JOIN baseline b
WHERE b.n_weeks >= 1;
$$;

COMMENT ON FUNCTION public.cohort_retention_drop_state(integer) IS
  'Retention-drop alert state for api-v1-alerts (t_4c54a967): the latest evaluable ''all''-channel week (signups >= p_min_cohort) with its first-claim rate and the trailing baseline mean. Zero rows when not evaluable (no week, no baseline, or stale >2 weeks — fail open). Threshold comparison lives in the edge check. service_role only.';

REVOKE EXECUTE ON FUNCTION public.cohort_retention_drop_state(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cohort_retention_drop_state(integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Support index for the weekly recompute (PAL scan by claimer + event).
-- ---------------------------------------------------------------------------

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_post_activity_logs_actor_activity
  ON public.post_activity_logs (actor_id, activity_type);

-- ---------------------------------------------------------------------------
-- 6. Alert vocabulary: add cohort_retention_drop (13 members).
-- ---------------------------------------------------------------------------

ALTER TABLE metrics.alerts DROP CONSTRAINT IF EXISTS metrics_alerts_alert_type_check;

ALTER TABLE metrics.alerts ADD CONSTRAINT metrics_alerts_alert_type_check
  CHECK (alert_type IN (
    'error_rate_high',
    'latency_high',
    'circuit_breaker_open',
    'login_spike',
    'vault_failures',
    'connection_pool_exhaustion',
    'service_unhealthy',
    'enrich_queue_pending_high',
    'ai_budget_high',
    'row_count_delta_anomaly',
    'retention_violation',
    'appeal_sla_breach',
    'cohort_retention_drop'
  ));

DO $$
DECLARE
  v_members integer;
BEGIN
  SELECT count(*) INTO v_members
  FROM pg_constraint
  WHERE conname = 'metrics_alerts_alert_type_check'
    AND contype = 'c';
  IF v_members <> 1 THEN
    RAISE EXCEPTION 'cohort retention migration: expected exactly one metrics_alerts_alert_type_check constraint, found %', v_members;
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 7. Weekly recorder (house idempotent-schedule idiom, 20261215080000).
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
            WHERE jobname = 'cohort-retention-weekly'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'cohort-retention-weekly',
            '15 5 * * 1',
            $cron$SELECT metrics.record_weekly_cohorts();$cron$
        );
    END IF;
END;
$$;

-- Initial populate so the dashboard and the alert have history from day one
-- (idempotent full recompute; a no-op on an empty corpus).
SELECT metrics.record_weekly_cohorts();

-- ---------------------------------------------------------------------------
-- 8. Verification (house pattern, 20261222000000).
-- ---------------------------------------------------------------------------

DO $$
DECLARE
  v_tableExists boolean;
  v_rlsEnabled boolean;
  v_policies integer;
  v_cronJobs integer;
  v_rpcGrants integer;
  v_checkDef text;
BEGIN
  SELECT count(*) > 0 INTO v_tableExists
  FROM pg_tables
  WHERE schemaname = 'metrics' AND tablename = 'weekly_cohort_retention';
  IF NOT v_tableExists THEN
    RAISE EXCEPTION 'cohort retention migration: metrics.weekly_cohort_retention missing';
  END IF;

  SELECT relrowsecurity INTO v_rlsEnabled
  FROM pg_class
  WHERE oid = 'metrics.weekly_cohort_retention'::regclass;
  IF NOT v_rlsEnabled THEN
    RAISE EXCEPTION 'cohort retention migration: weekly_cohort_retention RLS not enabled';
  END IF;

  SELECT count(*) INTO v_policies
  FROM pg_policies
  WHERE schemaname = 'metrics' AND tablename = 'weekly_cohort_retention';
  IF v_policies <> 0 THEN
    RAISE EXCEPTION 'cohort retention migration: expected zero RLS policies on weekly_cohort_retention, found %', v_policies;
  END IF;

  SELECT count(*) INTO v_cronJobs
  FROM cron.job
  WHERE jobname = 'cohort-retention-weekly';
  IF v_cronJobs <> 1 THEN
    RAISE EXCEPTION 'cohort retention migration: expected 1 cohort-retention-weekly cron job, found %', v_cronJobs;
  END IF;

  SELECT count(*) INTO v_rpcGrants
  FROM information_schema.routine_privileges
  WHERE routine_schema = 'public'
    AND routine_name = 'cohort_retention_drop_state'
    AND grantee = 'service_role'
    AND privilege_type = 'EXECUTE';
  IF v_rpcGrants <> 1 THEN
    RAISE EXCEPTION 'cohort retention migration: cohort_retention_drop_state missing service_role EXECUTE grant';
  END IF;

  SELECT pg_get_constraintdef(oid) INTO v_checkDef
  FROM pg_constraint
  WHERE conname = 'metrics_alerts_alert_type_check';
  IF v_checkDef NOT LIKE '%cohort_retention_drop%' THEN
    RAISE EXCEPTION 'cohort retention migration: alert_type CHECK does not include cohort_retention_drop';
  END IF;
END;
$$;