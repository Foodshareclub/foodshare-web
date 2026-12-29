-- Widen the synthetic-probe cleanup to every test-registration family seen
-- in production, and purge the residue the narrow pattern missed.
--
-- EVIDENCE (2026-12-28, production auth.users):
--   - notif-e2e-<hex>@simulator.amazonses.com: an E2E harness probe the old
--     pattern never matched (it only knew success+<label>-<digits>@simulator),
--     so it persisted and kept firing admin Telegram notifications.
--   - tamerlanium+fsverify<digits>@gmail.com: a probe variant absent from
--     every pattern list; persisted since 2026-12-01.
--
-- CHANGES:
--   - @simulator.amazonses.com is AWS test-only infrastructure: match ANY
--     local part there (subsumes the success+ families, future-proofs the
--     E2E harness naming).
--   - Add tamerlanium+fsverify<digits>@gmail.com.
--   - Keep fs-probe-, fsprobe and canary-notify families unchanged.
--   - The initial purge removes existing residue (verified 2 auth.users rows).
--   - Both the function and the purge clear NO ACTION references to
--     auth.users first (translation_*, audit.logged_actions, metrics.alerts);
--     a bare delete aborts on those FKs (hit in production 2026-12-28).
--
-- Companion change: the new-user webhook handler deletes test registrations
-- immediately (api-v1-notifications/lib/handlers/triggers.ts), so cron is
-- the backstop, not the mechanism. Keep the pattern lists in sync with
-- isSyntheticRegistration(), scripts/deploy.sh and
-- scripts/sql/verify-no-probe-emails.sql.
CREATE OR REPLACE FUNCTION public.cleanup_probe_registrations()
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'auth'
AS $$
DECLARE
  probe_email_pattern CONSTANT text := '^([^@\s]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|tamerlanium\+fsverify[0-9]*@gmail\.com|canary-notify-[0-9]+@foodshare\.club)$';
  probe_text_pattern CONSTANT text := '(^|[^A-Za-z0-9._%+-])([^@\s]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|tamerlanium\+fsverify[0-9]*@gmail\.com|canary-notify-[0-9]+@foodshare\.club)([^A-Za-z0-9._%+@-]|$)';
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

  -- NO ACTION foreign keys pointing at auth.users abort the user delete when
  -- a probe user is referenced (production inventory 2026-12-28:
  -- translation_sync_status, translation_usage_analytics,
  -- audit.logged_actions.changed_by, metrics.alerts.acknowledged_by — all
  -- uuid). Clear probe references first; every table is guarded so the
  -- disposable-PG harness (minimal schema) still exercises this function.
  IF cardinality(target_ids) > 0 THEN
    IF to_regclass('public.translation_sync_status') IS NOT NULL THEN
      EXECUTE 'DELETE FROM public.translation_sync_status WHERE user_id = ANY($1::uuid[])'
        USING target_ids;
    END IF;
    IF to_regclass('public.translation_usage_analytics') IS NOT NULL THEN
      EXECUTE 'DELETE FROM public.translation_usage_analytics WHERE user_id = ANY($1::uuid[])'
        USING target_ids;
    END IF;
    IF to_regclass('audit.logged_actions') IS NOT NULL THEN
      EXECUTE 'DELETE FROM audit.logged_actions WHERE changed_by = ANY($1::uuid[])'
        USING target_ids;
    END IF;
    IF to_regclass('metrics.alerts') IS NOT NULL THEN
      EXECUTE 'DELETE FROM metrics.alerts WHERE acknowledged_by = ANY($1::uuid[])'
        USING target_ids;
    END IF;
  END IF;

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
  'Deletes synthetic registration probe data (any *@simulator.amazonses.com, fs-probe-*@example.com, tamerlanium+fsprobe*/fsverify*@gmail.com, canary-notify-*@foodshare.club) from auth and email/history tables after 5 minutes.';

-- Immediate one-time purge of every existing synthetic probe artifact.
DO $$
DECLARE
  probe_email_pattern CONSTANT text := '^([^@\s]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|tamerlanium\+fsverify[0-9]*@gmail\.com|canary-notify-[0-9]+@foodshare\.club)$';
  probe_text_pattern CONSTANT text := '(^|[^A-Za-z0-9._%+-])([^@\s]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|tamerlanium\+fsverify[0-9]*@gmail\.com|canary-notify-[0-9]+@foodshare\.club)([^A-Za-z0-9._%+@-]|$)';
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

  -- Clear NO ACTION references before the user delete (same four tables as
  -- the function; the 2026-12-28 production residue had audit.logged_actions
  -- rows that abort the delete with a bare FK).
  IF to_regclass('public.translation_sync_status') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.translation_sync_status WHERE user_id IN (SELECT id FROM auth.users WHERE email ~* $1)'
      USING probe_email_pattern;
  END IF;
  IF to_regclass('public.translation_usage_analytics') IS NOT NULL THEN
    EXECUTE 'DELETE FROM public.translation_usage_analytics WHERE user_id IN (SELECT id FROM auth.users WHERE email ~* $1)'
      USING probe_email_pattern;
  END IF;
  IF to_regclass('audit.logged_actions') IS NOT NULL THEN
    EXECUTE 'DELETE FROM audit.logged_actions WHERE changed_by IN (SELECT id FROM auth.users WHERE email ~* $1)'
      USING probe_email_pattern;
  END IF;
  IF to_regclass('metrics.alerts') IS NOT NULL THEN
    EXECUTE 'DELETE FROM metrics.alerts WHERE acknowledged_by IN (SELECT id FROM auth.users WHERE email ~* $1)'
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
