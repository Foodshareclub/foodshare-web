-- Fix retention_violation alert on metrics.api_requests (2,603 rows past 9d window).
--
-- public.enforce_retention_schedule() wraps each enforcer in EXCEPTION WHEN others,
-- so if public.cleanup_old_metrics() fails (e.g. legacy references to
-- metrics.circuit_breaker_events / metrics.api_hourly_stats or missing search_path
-- qualification), the daily 04:00 umbrella cron hides the error until api-v1-alerts
-- pages on retention_violation.
--
-- This migration is idempotent:
--   1. Re-declares public.cleanup_old_metrics() with SET search_path TO '' and
--      schema-qualified self-hosted tables only (metrics.api_requests,
--      metrics.health_checks, metrics.alerts).
--   2. Runs public.cleanup_old_metrics() immediately to clear overdue rows on deploy.
--   3. Ensures retention-schedule-enforcement is scheduled once when pg_cron exists.

CREATE OR REPLACE FUNCTION public.cleanup_old_metrics() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_deleted integer := 0;
    v_count integer;
BEGIN
    DELETE FROM metrics.api_requests WHERE created_at < now() - interval '7 days';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_deleted := v_deleted + v_count;

    DELETE FROM metrics.health_checks WHERE created_at < now() - interval '7 days';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_deleted := v_deleted + v_count;

    DELETE FROM metrics.alerts WHERE acknowledged = true AND created_at < now() - interval '30 days';
    GET DIAGNOSTICS v_count = ROW_COUNT;
    v_deleted := v_deleted + v_count;

    RETURN v_deleted;
END;
$$;

COMMENT ON FUNCTION public.cleanup_old_metrics() IS
  'Removes old metrics data from the self-hosted api_requests (7d), health_checks (7d), and acknowledged alerts (30d) tables.';

REVOKE ALL ON FUNCTION public.cleanup_old_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_metrics() TO service_role;

-- Immediately purge overdue rows on deploy.
DO $$
BEGIN
  IF to_regclass('metrics.api_requests') IS NOT NULL
     AND to_regclass('metrics.health_checks') IS NOT NULL
     AND to_regclass('metrics.alerts') IS NOT NULL THEN
    PERFORM public.cleanup_old_metrics();
  END IF;
END $$;

-- Ensure the umbrella cron job is scheduled once when pg_cron is present.
DO $$
DECLARE
  jid bigint;
BEGIN
  IF to_regclass('cron.job') IS NOT NULL THEN
    FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'retention-schedule-enforcement' LOOP
      PERFORM cron.unschedule(jid);
    END LOOP;
    PERFORM cron.schedule(
      'retention-schedule-enforcement',
      '0 4 * * *',
      'SELECT public.enforce_retention_schedule()'
    );
  END IF;
END $$;
