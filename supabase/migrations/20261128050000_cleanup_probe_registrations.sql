-- Automatically clean up synthetic registration probe accounts (2026-11-28)
--
-- Matches probe emails:
--   - fs-probe-<digits>@example.com
--   - tamerlanium+fsprobe<digits>@gmail.com
--
-- 1. Purges any existing probe accounts immediately.
-- 2. Schedules a pg_cron job every 10 minutes to delete probe accounts older
--    than 5 minutes (leaving a brief window for active smoke/probe runs).

CREATE OR REPLACE FUNCTION public.cleanup_probe_registrations()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $$
DECLARE
  deleted_count bigint := 0;
BEGIN
  DELETE FROM auth.users
  WHERE email ~* '^(fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com)$'
    AND created_at < NOW() - INTERVAL '5 minutes';

  GET DIAGNOSTICS deleted_count = ROW_COUNT;
  IF deleted_count > 0 THEN
    RAISE NOTICE 'cleanup_probe_registrations: deleted % probe user(s)', deleted_count;
  END IF;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_probe_registrations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_probe_registrations() TO service_role;

COMMENT ON FUNCTION public.cleanup_probe_registrations() IS
  'Deletes synthetic registration probe users (fs-probe-*@example.com, tamerlanium+fsprobe*@gmail.com) older than 5 minutes.';

-- Immediate one-time purge of existing probe accounts
DO $$
DECLARE
  purged bigint := 0;
BEGIN
  DELETE FROM auth.users
  WHERE email ~* '^(fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com)$';

  GET DIAGNOSTICS purged = ROW_COUNT;
  RAISE NOTICE 'cleanup_probe_registrations (initial purge): deleted % probe user(s)', purged;
END $$;

-- Idempotent pg_cron schedule (every 10 minutes)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'cleanup-probe-registrations';

    PERFORM cron.schedule(
      'cleanup-probe-registrations',
      '*/10 * * * *',
      'SELECT public.cleanup_probe_registrations();'
    );
  END IF;
END $$;
