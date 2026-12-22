-- 20261220160000_analytics_pii_retention.sql
--
-- GDPR storage-limitation enforcement for the analytics PII surfaces
-- (card t_f9a6fb63; findings F-2 + F-4 of
-- docs/ANALYTICS_PII_REVIEW_2026-12-17.md rev 2, t_17c71e3f).
--
-- Fix 1 (F-4): drop the baseline open INSERT policy on
--   public.telegram_user_activity — it let any authenticated user inject
--   arbitrary rows. No legitimate client writer exists: the Telegram bot
--   writes through the service_role client (telegram-bot-foodshare →
--   _shared/supabase.ts getSupabaseClient() = SUPABASE_SERVICE_ROLE_KEY),
--   and the admin read policy stays.
--
-- Fix 2 (F-2): public.cleanup_analytics_pii() + daily pg_cron job
--   'analytics-pii-retention' (45 3 * * * — free slot; orphan purge 03:30,
--   umbrella 04:00). Windows are the settled rev-2 review table, expressed
--   as named constants. Per-table EXCEPTION guards: one missing surface
--   never aborts the sweep; the jsonb result records per-table counts and
--   skips.
--
-- Registry hand-off (sibling migration 20261219130000): the 19 rows seeded
--   enforcement='planned' with enforcer 'public.cleanup_analytics_pii
--   (t_f9a6fb63)' are flipped to dedicated_cron/active here, and six age
--   columns are corrected to the real columns — the sibling seeded
--   'created_at' for every row, but telegram_user_activity,
--   user_activity_summary, translation_analytics, forum_search_history,
--   forum_reading_history and forum_reading_progress have no created_at
--   (the violation monitor would skip them forever on undefined_column).
--
-- Stricter live windows are retained, not relaxed (sibling registry notes):
--   image_upload_metrics stays 90d (cleanup-image-metrics, weekly Sun
--   03:00) and email_logs stays 90d (email-health-events-cleanup, weekly
--   Sun 02:00); this function sweeps them at the review windows (180d/365d)
--   as a backstop only. post_activity_logs keeps its 7d orphan purge
--   (purge-orphaned-activity-logs, daily 03:30); the 365d full-table window
--   closes the sibling note "full-table window pending t_f9a6fb63".
--
-- user_events: retention only, never drop — the live writer (api-v1-metrics
--   POST /event, /events) and the app GDPR export read it (F-5 rev 2).
--   DELETE on the partitioned parent prunes to the touched partitions.
--
-- Fingerprint-only rule: no row values, no identifiers in this file.

-- ── Fix 1 (F-4): open INSERT policy on telegram_user_activity ──────────────

DROP POLICY IF EXISTS "Enable insert for authenticated users" ON public.telegram_user_activity;

-- ── Fix 2 (F-2): the enforcer ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.cleanup_analytics_pii()
    RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
AS $$
DECLARE
    -- Named window constants (settled decision, rev-2 review table):
    -- 365d security-forensics family (post_activity_logs, audit_logs,
    -- admin_audit_log, mfa_verification_attempts) — aligns audit_logs family.
    c_days_security constant integer := 365;
    -- 365d email family (campaign_recipients, email_bounce_events,
    -- email_delivery_log, email_automation_queue) — aligns campaign_recipients.
    c_days_email constant integer := 365;
    -- 180d behavioural family (profiles, browsing, telemetry, events).
    c_days_behavioural constant integer := 180;

    v_cutoff_security    timestamptz := now() - make_interval(days => c_days_security);
    v_cutoff_email       timestamptz := now() - make_interval(days => c_days_email);
    v_cutoff_behavioural timestamptz := now() - make_interval(days => c_days_behavioural);

    v_count   bigint;
    v_deleted jsonb := '{}'::jsonb;
    v_skipped jsonb := '{}'::jsonb;
BEGIN
    -- ── 365d security forensics ────────────────────────────────────────────
    BEGIN
        WITH d AS (
            DELETE FROM public.post_activity_logs WHERE created_at < v_cutoff_security RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('post_activity_logs', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('post_activity_logs', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.audit_logs WHERE created_at < v_cutoff_security RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('audit_logs', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('audit_logs', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.admin_audit_log WHERE created_at < v_cutoff_security RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('admin_audit_log', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('admin_audit_log', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.mfa_verification_attempts WHERE created_at < v_cutoff_security RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('mfa_verification_attempts', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('mfa_verification_attempts', SQLERRM);
    END;

    -- ── 365d email family ──────────────────────────────────────────────────
    BEGIN
        WITH d AS (
            DELETE FROM public.campaign_recipients WHERE created_at < v_cutoff_email RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('campaign_recipients', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('campaign_recipients', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.email_bounce_events WHERE created_at < v_cutoff_email RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('email_bounce_events', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('email_bounce_events', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.email_delivery_log WHERE created_at < v_cutoff_email RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('email_delivery_log', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('email_delivery_log', SQLERRM);
    END;

    -- Terminal statuses only: pending/processing rows are operational queue
    -- state, not history; a stuck pending row past the window is a violation
    -- the monitor pages on (same treatment as email_queue, sibling registry).
    BEGIN
        WITH d AS (
            DELETE FROM public.email_automation_queue
            WHERE created_at < v_cutoff_email AND status IN ('sent', 'completed', 'failed')
            RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('email_automation_queue', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('email_automation_queue', SQLERRM);
    END;

    -- Backstop below the stricter dedicated windows: email_logs 90d and
    -- image_upload_metrics 90d stay primary (weekly jobs); these sweeps only
    -- catch rows the dedicated jobs missed.
    BEGIN
        WITH d AS (
            DELETE FROM public.email_logs WHERE created_at < v_cutoff_email RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('email_logs', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('email_logs', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.image_upload_metrics WHERE uploaded_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('image_upload_metrics', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('image_upload_metrics', SQLERRM);
    END;

    -- ── 180d behavioural family ────────────────────────────────────────────
    -- date column: compare as date so the whole last-active day is kept.
    BEGIN
        WITH d AS (
            DELETE FROM public.telegram_user_activity
            WHERE last_message_date < (v_cutoff_behavioural)::date RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('telegram_user_activity', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('telegram_user_activity', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.user_activity_summary WHERE last_activity_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('user_activity_summary', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('user_activity_summary', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.views WHERE created_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('views', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('views', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.translation_usage_analytics WHERE created_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('translation_usage_analytics', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('translation_usage_analytics', SQLERRM);
    END;

    -- Partitioned: DELETE on the parent prunes to the touched partitions.
    BEGIN
        WITH d AS (
            DELETE FROM public.user_events WHERE created_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('user_events', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('user_events', v_count);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.translation_analytics WHERE "timestamp" < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('translation_analytics', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('translation_analytics', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.forum_search_history WHERE searched_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('forum_search_history', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('forum_search_history', SQLERRM);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.forum_reading_history WHERE viewed_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('forum_reading_history', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('forum_reading_history', v_count);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.forum_reading_progress WHERE last_read_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('forum_reading_progress', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('forum_reading_progress', v_count);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.forum_announcement_analytics WHERE created_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('forum_announcement_analytics', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('forum_announcement_analytics', v_count);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.challenge_activities WHERE created_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('challenge_activities', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('challenge_activities', v_count);
    END;

    BEGIN
        WITH d AS (
            DELETE FROM public.forum_activities WHERE created_at < v_cutoff_behavioural RETURNING 1
        )
        SELECT count(*) INTO v_count FROM d;
        v_deleted := v_deleted || jsonb_build_object('forum_activities', v_count);
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
        v_skipped := v_skipped || jsonb_build_object('forum_activities', v_count);
    END;

    RETURN jsonb_build_object('success', true, 'deleted', v_deleted, 'skipped', v_skipped);

EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object(
        'success', false,
        'error', jsonb_build_object('code', 'SERVER_ERROR', 'message', SQLERRM)
    );
END;
$$;

COMMENT ON FUNCTION public.cleanup_analytics_pii() IS
    'GDPR analytics PII retention sweep (t_f9a6fb63, F-2): deletes past-window rows from the 22 PII-bearing analytics/event surfaces (named constants: 365d security-forensics and email families, 180d behavioural); per-table EXCEPTION guards; returns jsonb {success, deleted, skipped}; email_automation_queue terminal statuses only. Run daily via pg_cron: cron.schedule(''analytics-pii-retention'', ''45 3 * * *'', ''SELECT public.cleanup_analytics_pii()'').';

REVOKE EXECUTE ON FUNCTION public.cleanup_analytics_pii() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_analytics_pii() TO service_role;

-- ── Registry flip (sibling 20261219130000 hand-off) ─────────────────────────

UPDATE public.retention_schedule
SET enforcer    = 'public.cleanup_analytics_pii',
    enforcement = 'dedicated_cron',
    status      = 'active',
    updated_at  = now()
WHERE table_name IN (
    'public.audit_logs', 'public.telegram_user_activity', 'public.user_activity_summary',
    'public.views', 'public.translation_usage_analytics', 'public.user_events',
    'public.campaign_recipients', 'public.email_bounce_events', 'public.admin_audit_log',
    'public.translation_analytics', 'public.forum_search_history', 'public.forum_reading_history',
    'public.forum_reading_progress', 'public.email_delivery_log', 'public.email_automation_queue',
    'public.forum_announcement_analytics', 'public.challenge_activities', 'public.forum_activities',
    'public.mfa_verification_attempts'
);

-- Age-column corrections: the sibling seeded 'created_at' for every planned
-- row; these six tables have no created_at, and the violation monitor skips
-- undefined_column rows forever. Verified against corpus DDL 2026-12-20.
UPDATE public.retention_schedule SET age_column = 'last_message_date' WHERE table_name = 'public.telegram_user_activity';
UPDATE public.retention_schedule SET age_column = 'last_activity_at'  WHERE table_name = 'public.user_activity_summary';
UPDATE public.retention_schedule SET age_column = 'timestamp'         WHERE table_name = 'public.translation_analytics';
UPDATE public.retention_schedule SET age_column = 'searched_at'       WHERE table_name = 'public.forum_search_history';
UPDATE public.retention_schedule SET age_column = 'viewed_at'         WHERE table_name = 'public.forum_reading_history';
UPDATE public.retention_schedule SET age_column = 'last_read_at'      WHERE table_name = 'public.forum_reading_progress';

-- Close the sibling notes this card owns (notes only — windows unchanged).
UPDATE public.retention_schedule
SET notes = 'orphan-stamped rows only (t_b7eb146e); daily 03:30; full-table 365d via public.cleanup_analytics_pii (t_f9a6fb63)',
    updated_at = now()
WHERE table_name = 'public.post_activity_logs';

UPDATE public.retention_schedule
SET notes = 'weekly Sunday 03:00 primary (stricter 90d kept); 180d backstop via public.cleanup_analytics_pii (t_f9a6fb63)',
    updated_at = now()
WHERE table_name = 'public.image_upload_metrics';

UPDATE public.retention_schedule
SET notes = 'weekly Sunday 02:00 primary via email-health-events-cleanup (stricter 90d kept); 365d backstop via public.cleanup_analytics_pii (t_f9a6fb63)',
    updated_at = now()
WHERE table_name = 'public.email_logs';

-- ── Idempotent schedule (house idiom, cf. 20261215100000) ───────────────────

DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'analytics-pii-retention'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'analytics-pii-retention',
            '45 3 * * *',
            $cron$SELECT public.cleanup_analytics_pii();$cron$
        );
    END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';