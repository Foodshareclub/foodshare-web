-- Fix retention_violation alert on metrics.api_requests (2,846+ rows past 9d window).
--
-- public.enforce_retention_schedule() wraps each enforcer in EXCEPTION WHEN others,
-- so if public.cleanup_old_metrics() fails (e.g. legacy references to
-- metrics.circuit_breaker_events / metrics.api_hourly_stats or column drift such
-- as metrics.health_checks.checked_at vs created_at), the daily 04:00 umbrella
-- cron hides the error until api-v1-alerts pages on retention_violation.
--
-- Live deploy of the initial version rolled back on 2026-12-25 because production's
-- metrics.health_checks uses checked_at while the fresh migration corpus uses
-- created_at. This version resolves the actual columns present in
-- information_schema.columns so it succeeds identically on production and fresh DBs.
--
-- This migration is idempotent:
--   1. Re-declares public.cleanup_old_metrics() with SET search_path TO '' and
--      schema-qualified self-hosted tables only (metrics.api_requests,
--      metrics.health_checks, metrics.alerts), adapting to checked_at/created_at
--      and optional acknowledged column drift.
--   2. Runs public.cleanup_old_metrics() immediately to clear overdue rows on deploy.
--   3. Ensures retention-schedule-enforcement is scheduled once when pg_cron exists.

CREATE OR REPLACE FUNCTION public.cleanup_old_metrics() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
    v_deleted integer := 0;
    v_count integer;
    v_hc_ts text;
    v_alerts_has_ack boolean;
BEGIN
    IF pg_catalog.to_regclass('metrics.api_requests') IS NOT NULL THEN
        DELETE FROM metrics.api_requests WHERE created_at < pg_catalog.now() - interval '7 days';
        GET DIAGNOSTICS v_count = ROW_COUNT;
        v_deleted := v_deleted + v_count;
    END IF;

    IF pg_catalog.to_regclass('metrics.health_checks') IS NOT NULL THEN
        SELECT CASE
            WHEN EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'metrics' AND table_name = 'health_checks' AND column_name = 'checked_at'
            ) THEN 'checked_at'
            WHEN EXISTS (
                SELECT 1 FROM information_schema.columns
                WHERE table_schema = 'metrics' AND table_name = 'health_checks' AND column_name = 'created_at'
            ) THEN 'created_at'
            ELSE NULL
        END INTO v_hc_ts;

        IF v_hc_ts IS NOT NULL THEN
            EXECUTE pg_catalog.format(
                'DELETE FROM metrics.health_checks WHERE %I < pg_catalog.now() - interval ''7 days''',
                v_hc_ts
            );
            GET DIAGNOSTICS v_count = ROW_COUNT;
            v_deleted := v_deleted + v_count;
        END IF;
    END IF;

    IF pg_catalog.to_regclass('metrics.alerts') IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'metrics' AND table_name = 'alerts' AND column_name = 'acknowledged'
        ) INTO v_alerts_has_ack;

        IF v_alerts_has_ack THEN
            EXECUTE 'DELETE FROM metrics.alerts WHERE acknowledged = true AND created_at < pg_catalog.now() - interval ''30 days''';
        ELSE
            DELETE FROM metrics.alerts WHERE created_at < pg_catalog.now() - interval '30 days';
        END IF;
        GET DIAGNOSTICS v_count = ROW_COUNT;
        v_deleted := v_deleted + v_count;
    END IF;

    RETURN v_deleted;
END;
$$;

COMMENT ON FUNCTION public.cleanup_old_metrics() IS
  'Removes old metrics data from the self-hosted api_requests (7d), health_checks (7d, checked_at or created_at), and alerts (30d, acknowledged-only when column exists) tables.';

REVOKE ALL ON FUNCTION public.cleanup_old_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_metrics() TO service_role;

-- Immediately purge overdue rows on deploy.
DO $$
BEGIN
  IF pg_catalog.to_regclass('metrics.api_requests') IS NOT NULL THEN
    PERFORM public.cleanup_old_metrics();
  END IF;
END $$;

-- Ensure the umbrella cron job is scheduled once when pg_cron is present.
DO $$
DECLARE
  jid bigint;
BEGIN
  IF pg_catalog.to_regclass('cron.job') IS NOT NULL THEN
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
