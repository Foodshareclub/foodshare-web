-- Retention-enforcer cron health visibility (t_62e5af9b, clause 4 of
-- t_7def5a17: no silence on real faults).
--
-- The _analytics log-retention backlog (23.8 GB; prune job
-- log-retention-30-days failing every 15 minutes on the 60s cluster
-- statement_timeout) alerted nothing, because retention_violations() and
-- api-v1-alerts only see the application database. pg_cron lives HERE:
-- cron.job and cron.job_run_details record the job's runs even though the
-- job dispatches into _supabase (cron.schedule_in_database). This monitor
-- reads that run history and pages through the retention_enforcer_unhealthy
-- alert type (api-v1-alerts checkRetentionEnforcerHealth).
--
-- Scope: active cron jobs whose name contains 'retention'. Two signals:
--   failing  — at least two consecutive non-succeeded runs (a single
--              transient failure does not page);
--   overdue  — the job has run before (first run older than the cutoff)
--              and its newest run is older than a cadence-aware cutoff:
--              hourly-or-finer schedule (hour field '*') -> 4 hours,
--              daily schedule -> 48 hours. Weekly-or-sparser schedules
--              get no overdue rule (mid-week silence is normal for them);
--              they still page on consecutive failures.
-- A job with no run history is never flagged: a freshly scheduled job has
-- not had its first tick yet.
--
-- No existing threshold changes: one new function, one new alert_type
-- member (13 -> 14, on top of the 20261223000000 set), one new edge check.

CREATE OR REPLACE FUNCTION public.retention_enforcer_health()
RETURNS TABLE (
  jobid bigint,
  jobname text,
  schedule text,
  last_run_at timestamptz,
  consecutive_failures bigint,
  reason text,
  last_error text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  j             record;
  d             record;
  v_last_run    timestamptz;
  v_first_seen  timestamptz;
  v_last_status text;
  v_last_error  text;
  v_consec      bigint := 0;
  v_cutoff      timestamptz;
  v_parts       text[];
  v_reason      text;
BEGIN
  FOR j IN
    -- Aliased: jobid/jobname/schedule would otherwise collide with the OUT
    -- parameters and raise "column reference is ambiguous" (house pitfall,
    -- 20261219130000).
    SELECT c.jobid AS j_jobid, c.jobname AS j_jobname, c.schedule AS j_schedule
    FROM cron.job c
    WHERE c.active
      AND c.jobname LIKE '%retention%'
    ORDER BY c.jobid
  LOOP
    -- Leading consecutive failures, newest run first (job_run_details is
    -- pruned to 3 days by the cleanup-job-run-details cron; 60 rows cover
    -- hours of a 15-minute cadence and days of a daily one).
    v_consec := 0;
    FOR d IN
      SELECT r.status
      FROM cron.job_run_details r
      WHERE r.jobid = j.j_jobid
      ORDER BY r.start_time DESC
      LIMIT 60
    LOOP
      IF d.status = 'succeeded' THEN
        EXIT;
      END IF;
      v_consec := v_consec + 1;
    END LOOP;

    SELECT max(r.start_time), min(r.start_time)
    INTO v_last_run, v_first_seen
    FROM cron.job_run_details r
    WHERE r.jobid = j.j_jobid;

    SELECT r.status, left(coalesce(r.return_message, ''), 200)
    INTO v_last_status, v_last_error
    FROM cron.job_run_details r
    WHERE r.jobid = j.j_jobid
    ORDER BY r.start_time DESC
    LIMIT 1;

    -- Cadence-aware overdue cutoff. Standard 5-field cron only; hour field
    -- '*' means hourly-or-finer, dom/month/dow all '*' means daily.
    -- Anything sparser (weekly+) gets no overdue rule.
    -- regexp_split_to_array, NOT string_to_array: the latter is a literal
    -- delimiter split and would collapse every schedule to one field.
    v_reason := NULL;
    v_cutoff := NULL;
    v_parts := regexp_split_to_array(btrim(j.j_schedule), '\s+');
    IF cardinality(v_parts) = 5 THEN
      IF v_parts[2] = '*' THEN
        v_cutoff := now() - interval '4 hours';
      ELSIF v_parts[3] = '*' AND v_parts[4] = '*' AND v_parts[5] = '*' THEN
        v_cutoff := now() - interval '48 hours';
      END IF;
    END IF;

    IF v_consec >= 2 THEN
      v_reason := 'failing';
    ELSIF v_cutoff IS NOT NULL
      AND v_first_seen IS NOT NULL
      AND v_first_seen < v_cutoff
      AND (v_last_run IS NULL OR v_last_run < v_cutoff) THEN
      v_reason := 'overdue';
    END IF;

    IF v_reason IS NOT NULL THEN
      jobid := j.j_jobid;
      jobname := j.j_jobname;
      schedule := j.j_schedule;
      last_run_at := v_last_run;
      consecutive_failures := v_consec;
      reason := v_reason;
      last_error :=
        CASE WHEN v_last_status IS DISTINCT FROM 'succeeded'
             THEN v_last_error ELSE NULL END;
      RETURN NEXT;
    END IF;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.retention_enforcer_health() IS
  'Retention-enforcer cron health monitor (t_62e5af9b): rows for active ''%retention%'' cron jobs that are failing (>=2 consecutive non-succeeded runs) or overdue (cadence-aware: hourly+ -> 4h, daily -> 48h since newest run; weekly+ exempt; first-run grace). Empty result = enforcers healthy. The api-v1-alerts battery pages on a non-empty result via the retention_enforcer_unhealthy alert type. Service-role only.';

REVOKE ALL ON FUNCTION public.retention_enforcer_health() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retention_enforcer_health() TO service_role;

-- ---------------------------------------------------------------------------
-- Alert vocabulary: add retention_enforcer_unhealthy (14 members) on top of
-- the 20261223000000 set. The edge AlertType union emits it too.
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
    'cohort_retention_drop',
    'retention_enforcer_unhealthy'
  ));

DO $$
DECLARE
  v_members integer;
  v_checkDef text;
BEGIN
  SELECT count(*) INTO v_members
  FROM pg_constraint
  WHERE conname = 'metrics_alerts_alert_type_check'
    AND contype = 'c';
  IF v_members <> 1 THEN
    RAISE EXCEPTION 'retention enforcer health migration: expected exactly one metrics_alerts_alert_type_check constraint, found %', v_members;
  END IF;
  SELECT pg_get_constraintdef(oid) INTO v_checkDef
  FROM pg_constraint
  WHERE conname = 'metrics_alerts_alert_type_check';
  IF v_checkDef NOT LIKE '%retention_enforcer_unhealthy%' THEN
    RAISE EXCEPTION 'retention enforcer health migration: alert_type CHECK does not include retention_enforcer_unhealthy';
  END IF;
END;
$$;