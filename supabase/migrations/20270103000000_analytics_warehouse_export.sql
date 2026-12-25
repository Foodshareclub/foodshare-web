-- Aggregate-only warehouse export for growth analysis (card t_f970a9f9).
--
-- Ruling recorded on the card 2026-12-22: the MotherDuck analytics export
-- is sanctioned AGGREGATE-ONLY. Row-level PII (email, names) and precise
-- location must not be pushed to the third-party warehouse. The
-- api-v1-analytics sync is remediated to export only the COUNT-only
-- public.daily_stats rollup (docs/ANALYTICS_PII_REVIEW_2026-12-17.md:
-- "aggregate-only rollups: no per-user identifiers — no PII action").
--
-- This migration adds the daily schedule: recompute yesterday's rollup,
-- then POST mode=incremental to api-v1-analytics with the Vault-held
-- service credential (same shape as trigger_digest_edge_function,
-- 20261216195500). The 00:05 update-daily-stats job computes CURRENT_DATE
-- five minutes into the day, so each row is systematically near-zero;
-- recomputing CURRENT_DATE - 1 here (idempotent upsert on the date PK)
-- makes the exported row meaningful.
--
-- Rule 16 note: the Rust job-worker owns no schedules today (JOBS_ENABLED
-- defaults to false and no pg_cron job points at /jobs/*), and §6 of
-- docs/rust-migration.md gates any worker cutover per job. This follows
-- the established pg_cron -> edge-function shape (20261126070000 LACF,
-- 20261216195500 digest) rather than adding a never-executed worker job.

CREATE OR REPLACE FUNCTION public.trigger_analytics_warehouse_export()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  service_key text;
BEGIN
  -- Finalize yesterday's rollup before exporting. Idempotent: the function
  -- upserts ON CONFLICT (date), so re-runs are safe.
  PERFORM public.update_daily_stats(CURRENT_DATE - 1);

  SELECT decrypted_secret INTO service_key FROM vault.decrypted_secrets
    WHERE name = 'SERVICE_ROLE_KEY';
  IF nullif(btrim(service_key), '') IS NULL THEN
    RAISE EXCEPTION 'Missing analytics export service credential';
  END IF;

  RETURN net.http_post(
    url := 'http://kong:8000/functions/v1/api-v1-analytics',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || service_key
    ),
    body := jsonb_build_object('mode', 'incremental'),
    timeout_milliseconds := 60000
  );
END;
$$;

REVOKE ALL ON FUNCTION public.trigger_analytics_warehouse_export() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trigger_analytics_warehouse_export() TO postgres, service_role;

COMMENT ON FUNCTION public.trigger_analytics_warehouse_export() IS
  'Finalize yesterday''s daily_stats rollup, then POST mode=incremental to api-v1-analytics (aggregate-only export, t_f970a9f9, ruling 2026-12-22). Run daily via pg_cron: cron.schedule(''analytics-warehouse-export-daily'', ''15 0 * * *'', ''SELECT public.trigger_analytics_warehouse_export()'').';

-- Idempotent scheduling: unschedule by jobid before re-adding (a bare
-- cron.unschedule(name) raises on first apply; to_regprocedure-only guard
-- rolled back in prod once — t_3498002b).
DO $$
DECLARE job_id bigint;
BEGIN
  IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
    FOR job_id IN
      SELECT jobid FROM cron.job WHERE jobname = 'analytics-warehouse-export-daily'
    LOOP
      PERFORM cron.unschedule(job_id);
    END LOOP;
    PERFORM cron.schedule(
      'analytics-warehouse-export-daily',
      '15 0 * * *',
      'SELECT public.trigger_analytics_warehouse_export()');
  END IF;
END $$;