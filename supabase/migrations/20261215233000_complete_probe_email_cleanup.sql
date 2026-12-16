-- Complete test-email cleanup for synthetic registration probes.
--
-- The deploy smoke creates addresses shaped like:
--   success+signup-native-capture-<digits>@simulator.amazonses.com
--   success+signup-web-capture-<digits>@simulator.amazonses.com
-- Older runs also used:
--   success+notifier-check-<digits>@simulator.amazonses.com
--   success+signup-capture-<digits>@simulator.amazonses.com
--   fs-probe-<digits>@example.com
--   tamerlanium+fsprobe<digits>@gmail.com
--   canary-notify-<digits>@foodshare.club
--
-- Deleting auth.users alone leaves the address in email tables, GoTrue audit
-- entries, and pg_net response history. The function removes every stored
-- artifact for those synthetic addresses, with a five-minute grace period for
-- an active deploy probe. The one-time purge removes all existing probe data.

CREATE OR REPLACE FUNCTION public.cleanup_probe_registrations()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $$
DECLARE
  probe_email_pattern CONSTANT text := '^(success\+(notifier-check-|signup-(native-|web-)?capture-)[0-9]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|canary-notify-[0-9]+@foodshare\.club)$';
  probe_text_pattern CONSTANT text := '(^|[^A-Za-z0-9._%+-])(success\+(notifier-check-|signup-(native-|web-)?capture-)[0-9]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|canary-notify-[0-9]+@foodshare\.club)([^A-Za-z0-9._%+@-]|$)';
  cutoff CONSTANT timestamptz := NOW() - INTERVAL '5 minutes';
  target_ids uuid[];
  deleted_count bigint := 0;
  changed bigint;
  auxiliary_deleted bigint := 0;
BEGIN
  SELECT coalesce(array_agg(id), '{}'::uuid[])
    INTO target_ids
    FROM auth.users
   WHERE email ~* probe_email_pattern
     AND created_at < cutoff;

  -- GoTrue side tables that can outlive a direct SQL delete of auth.users.
  IF cardinality(target_ids) > 0 THEN
    IF to_regclass('auth.refresh_tokens') IS NOT NULL THEN
      EXECUTE 'DELETE FROM auth.refresh_tokens WHERE user_id::text = ANY($1::text[])'
        USING target_ids::text[];
      GET DIAGNOSTICS changed = ROW_COUNT;
      auxiliary_deleted := auxiliary_deleted + changed;
    END IF;
    IF to_regclass('auth.sessions') IS NOT NULL THEN
      EXECUTE 'DELETE FROM auth.sessions WHERE user_id = ANY($1::uuid[])'
        USING target_ids;
      GET DIAGNOSTICS changed = ROW_COUNT;
      auxiliary_deleted := auxiliary_deleted + changed;
    END IF;
  END IF;

  DELETE FROM public.email_queue
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND recipient_email ~* probe_email_pattern;
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  DELETE FROM public.email_dead_letter_queue
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND recipient_email ~* probe_email_pattern;
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  DELETE FROM public.email_logs
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND recipient_email ~* probe_email_pattern;
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  DELETE FROM public.email_audit_log
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND (coalesce(target_email, '') ~* probe_email_pattern
          OR coalesce(details::text, '') ~* probe_text_pattern);
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  DELETE FROM public.email_suppressions
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND email ~* probe_email_pattern;
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  DELETE FROM public.email_suppression_list
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND email ~* probe_email_pattern;
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  DELETE FROM public.email_bounce_events
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND email ~* probe_email_pattern;
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  DELETE FROM public.analytics_staging_users
   WHERE (created_at IS NULL OR created_at < cutoff)
     AND email ~* probe_email_pattern;
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  IF to_regclass('net._http_response') IS NOT NULL THEN
    EXECUTE 'DELETE FROM net._http_response
              WHERE (created IS NULL OR created < $2)
                AND content ~* $1'
      USING probe_text_pattern, cutoff;
    GET DIAGNOSTICS changed = ROW_COUNT;
    auxiliary_deleted := auxiliary_deleted + changed;
  END IF;

  IF to_regclass('auth.audit_log_entries') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.audit_log_entries
              WHERE (created_at IS NULL OR created_at < $2)
                AND payload::text ~* $1'
      USING probe_text_pattern, cutoff;
    GET DIAGNOSTICS changed = ROW_COUNT;
    auxiliary_deleted := auxiliary_deleted + changed;
  END IF;

  DELETE FROM public.profiles
   WHERE id = ANY(target_ids)
      OR ((created_time IS NULL OR created_time < cutoff)
          AND coalesce(email, '') ~* probe_email_pattern);
  GET DIAGNOSTICS changed = ROW_COUNT;
  auxiliary_deleted := auxiliary_deleted + changed;

  IF cardinality(target_ids) > 0 THEN
    DELETE FROM auth.users WHERE id = ANY(target_ids);
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
  END IF;

  -- Orphaned GoTrue sessions/tokens cannot be reached by email once their user
  -- row is gone. Any session or refresh token whose user no longer exists is
  -- unusable authentication residue and is safe to remove.
  IF to_regclass('auth.sessions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.sessions s
              WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = s.user_id::text)';
    GET DIAGNOSTICS changed = ROW_COUNT;
    auxiliary_deleted := auxiliary_deleted + changed;
  END IF;
  IF to_regclass('auth.refresh_tokens') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.refresh_tokens rt
              WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = rt.user_id::text)';
    GET DIAGNOSTICS changed = ROW_COUNT;
    auxiliary_deleted := auxiliary_deleted + changed;
  END IF;

  IF deleted_count > 0 OR auxiliary_deleted > 0 THEN
    RAISE NOTICE 'cleanup_probe_registrations: deleted % probe user(s) and % auxiliary row(s)',
      deleted_count, auxiliary_deleted;
  END IF;
  RETURN deleted_count;
END;
$$;

REVOKE ALL ON FUNCTION public.cleanup_probe_registrations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cleanup_probe_registrations() TO service_role;

COMMENT ON FUNCTION public.cleanup_probe_registrations() IS
  'Deletes synthetic registration probe data (success+notifier-check/signup-capture/signup-native-capture/signup-web-capture@simulator.amazonses.com, fs-probe-*@example.com, tamerlanium+fsprobe*@gmail.com, canary-notify-*@foodshare.club) from auth and email/history tables after 5 minutes.';

-- Immediate one-time purge of every existing synthetic probe artifact.
DO $$
DECLARE
  probe_email_pattern CONSTANT text := '^(success\+(notifier-check-|signup-(native-|web-)?capture-)[0-9]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|canary-notify-[0-9]+@foodshare\.club)$';
  probe_text_pattern CONSTANT text := '(^|[^A-Za-z0-9._%+-])(success\+(notifier-check-|signup-(native-|web-)?capture-)[0-9]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|canary-notify-[0-9]+@foodshare\.club)([^A-Za-z0-9._%+@-]|$)';
  purged bigint := 0;
BEGIN
  DELETE FROM public.email_queue WHERE recipient_email ~* probe_email_pattern;
  DELETE FROM public.email_dead_letter_queue WHERE recipient_email ~* probe_email_pattern;
  DELETE FROM public.email_logs WHERE recipient_email ~* probe_email_pattern;
  DELETE FROM public.email_audit_log
   WHERE coalesce(target_email, '') ~* probe_email_pattern
      OR coalesce(details::text, '') ~* probe_text_pattern;
  DELETE FROM public.email_suppressions WHERE email ~* probe_email_pattern;
  DELETE FROM public.email_suppression_list WHERE email ~* probe_email_pattern;
  DELETE FROM public.email_bounce_events WHERE email ~* probe_email_pattern;
  DELETE FROM public.analytics_staging_users WHERE email ~* probe_email_pattern;
  DELETE FROM public.profiles WHERE coalesce(email, '') ~* probe_email_pattern;

  IF to_regclass('net._http_response') IS NOT NULL THEN
    EXECUTE 'DELETE FROM net._http_response WHERE content ~* $1' USING probe_text_pattern;
  END IF;
  IF to_regclass('auth.audit_log_entries') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.audit_log_entries WHERE payload::text ~* $1' USING probe_text_pattern;
  END IF;
  IF to_regclass('auth.refresh_tokens') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.refresh_tokens WHERE user_id::text IN (SELECT id::text FROM auth.users WHERE email ~* $1)'
      USING probe_email_pattern;
  END IF;
  IF to_regclass('auth.sessions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.sessions WHERE user_id IN (SELECT id FROM auth.users WHERE email ~* $1)'
      USING probe_email_pattern;
  END IF;

  DELETE FROM auth.users WHERE email ~* probe_email_pattern;
  GET DIAGNOSTICS purged = ROW_COUNT;

  -- Remove historical orphaned GoTrue token/session rows left by earlier
  -- direct auth.users deletions, before the orphan check in verification.
  IF to_regclass('auth.sessions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.sessions s
              WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = s.user_id::text)';
  END IF;
  IF to_regclass('auth.refresh_tokens') IS NOT NULL THEN
    EXECUTE 'DELETE FROM auth.refresh_tokens rt
              WHERE NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id::text = rt.user_id::text)';
  END IF;

  RAISE NOTICE 'cleanup_probe_registrations (initial purge): deleted % probe user(s)', purged;
END $$;

-- Idempotent pg_cron schedule (every 10 minutes).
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
