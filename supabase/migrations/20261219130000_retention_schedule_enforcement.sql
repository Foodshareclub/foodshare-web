-- Retention schedule per table + umbrella enforcement job + violation alert
-- (privacy wave card t_17596f22).
--
-- The estate already had ~25 cleanup enforcers; only some were wired to
-- pg_cron. This migration makes the schedule machine-readable
-- (public.retention_schedule), closes the orphan gap with one umbrella job
-- (retention-schedule-enforcement, daily 04:00 database time), and adds a
-- violation monitor (public.retention_violations) that the api-v1-alerts
-- battery pages on through the new 'retention_violation' alert type.
--
-- Scope boundaries (do not duplicate sibling cards):
--   * t_f9a6fb63 (ready) owns cleanup_analytics_pii() + the analytics PII
--     windows (audit_logs, views, user_events, telegram_user_activity, ...).
--     Those tables are seeded here with enforcement='planned' so the schedule
--     is complete; this job does NOT run them and the violation monitor
--     ignores them until that card flips them to active.
--   * t_3498002b (running) owns the event-driven erasure pipeline
--     (privacy_erasure_registry / erase_user_data). Account-deletion erasure
--     is not a time window and stays out of this registry; see
--     docs/RETENTION_SCHEDULE.md §Event-driven deletion.
--   * Logflare/Loki application logs are a different database and a
--     deploy-time concern: docs/LOG_RETENTION.md (30d window, 5 GiB cap).
--
-- Also widens the metrics.alerts alert_type CHECK with 'retention_violation'
-- AND restores 'row_count_delta_anomaly', which 20261218090000 dropped when
-- it re-declared the closed set (the edge battery still emits it — without
-- the member its inserts would fail the constraint).

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. The registry — one row per table with a retention story.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.retention_schedule (
  table_name     text PRIMARY KEY,          -- schema-qualified
  retention_days integer CHECK (retention_days IS NULL OR retention_days > 0),
  grace_days     integer NOT NULL DEFAULT 7 CHECK (grace_days >= 0),
  age_column     text,                      -- column the violation monitor ages on
  enforcer       text NOT NULL,             -- function or cron job that deletes
  enforcement    text NOT NULL CHECK (enforcement IN
                 ('umbrella_cron', 'dedicated_cron', 'planned')),
  status         text NOT NULL DEFAULT 'active' CHECK (status IN
                 ('active', 'pending')),
  notes          text,
  updated_at     timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.retention_schedule IS
  'Machine-readable retention schedule (t_17596f22). One row per table: '
  'how long rows live, what deletes them, and how that enforcement is '
  'wired. umbrella_cron = run by enforce_retention_schedule(); '
  'dedicated_cron = has its own pg_cron job; planned = window settled by a '
  'sibling card, enforcer not live yet. Human doc: docs/RETENTION_SCHEDULE.md. '
  'Service-role managed; no client access.';

ALTER TABLE public.retention_schedule ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.retention_schedule FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.retention_schedule TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Seed — every measured window. Windows come from the enforcer bodies in
--    the corpus and supabase/oracle/catalog.json cronJobs (verified 2026-12-19).
-- ---------------------------------------------------------------------------

-- Umbrella-enforced: enforcer function existed with NO cron job. The daily
-- retention-schedule-enforcement job runs these.
INSERT INTO public.retention_schedule
  (table_name, retention_days, grace_days, age_column, enforcer, enforcement, notes)
VALUES
  ('public.post_views',                    90,  7, 'created_at',   'public.cleanup_old_analytics',      'umbrella_cron', NULL),
  ('public.api_analytics',                 90,  7, 'created_at',   'public.cleanup_old_analytics',      'umbrella_cron', NULL),
  ('public.email_audit_log',              365,  7, 'created_at',   'public.cleanup_old_audit_logs',     'umbrella_cron', 'severity=info only; warning/critical kept longer by the enforcer'),
  ('public.notification_delivery_log',    90,  7, 'created_at',   'public.cleanup_old_notifications',  'umbrella_cron', 'delivered 90d / failed 30d; violation check uses the 90d bound'),
  ('public.notification_queue',           30,  7, 'created_at',   'public.cleanup_old_notifications',  'umbrella_cron', 'terminal statuses only'),
  ('public.notification_digest_queue',     7,  7, 'created_at',   'public.cleanup_old_notifications',  'umbrella_cron', 'also covered by notification-digest-cleanup; umbrella run is idempotent'),
  ('public.in_app_notifications',         30,  7, 'read_at',      'public.cleanup_old_notifications',  'umbrella_cron', 'read notifications only; unread rows have no age bound by design'),
  ('public.email_suppressions',            1,  1, 'expires_at',   'public.cleanup_old_notifications',  'umbrella_cron', 'deleted once expires_at passes; window is the grace, not a keep-time'),
  ('public.email_queue',                  30,  7, 'created_at',   'public.cleanup_old_queue_items',    'umbrella_cron', 'terminal statuses only; a stuck pending row older than the window is also a violation'),
  ('public.forum_drafts',                 30,  7, 'last_saved_at', 'public.cleanup_old_drafts',        'umbrella_cron', NULL),
  ('public.telegram_user_states',          1,  1, 'updated_at',   'public.cleanup_old_telegram_states','umbrella_cron', '24h TTL; operational state, not user data'),
  ('public.content_translations',        NULL,  0, NULL,           'public.cleanup_expired_translations','umbrella_cron', 'compound predicate (expires_at AND hit_count < 5); umbrella enforces, monitor skips'),
  ('public.geocoding_cache',              30,  7, 'cached_at',    'public.cleanup_geocoding_cache',    'umbrella_cron', NULL),
  ('security.login_attempts',             30,  7, 'created_at',   'public.cleanup_login_attempts',     'umbrella_cron', NULL),
  ('public.location_update_queue',        30,  7, 'completed_at', 'public.cleanup_old_geocode_queue',  'umbrella_cron', 'completed rows only'),
  ('metrics.api_requests',                 7,  2, 'created_at',   'public.cleanup_old_metrics',        'umbrella_cron', NULL),
  ('metrics.health_checks',                7,  2, 'created_at',   'public.cleanup_old_metrics',        'umbrella_cron', NULL),
  ('metrics.alerts',                     NULL,  0, NULL,           'public.cleanup_old_metrics',        'umbrella_cron', 'acknowledged rows > 30d only; unacknowledged alerts must persist, monitor skips')
ON CONFLICT (table_name) DO NOTHING;

-- Dedicated cron: already scheduled in supabase/oracle/catalog.json. Documented
-- here so the schedule is complete and the violation monitor covers them; the
-- umbrella job does NOT re-run them.
INSERT INTO public.retention_schedule
  (table_name, retention_days, grace_days, age_column, enforcer, enforcement, notes)
VALUES
  ('cron.job_run_details',                 3,  1, 'end_time',    'cleanup-job-run-details',        'dedicated_cron', 'daily 02:00'),
  ('public.email_health_events',          30,  7, 'created_at',  'email-health-events-cleanup',   'dedicated_cron', 'weekly Sunday 02:00'),
  ('public.email_logs',                   90,  7, 'created_at',  'email-health-events-cleanup',   'dedicated_cron', 'weekly Sunday 02:00'),
  ('public.email_provider_metrics',       90,  7, 'date',        'email-health-events-cleanup',   'dedicated_cron', 'weekly Sunday 02:00'),
  ('public.image_upload_metrics',         90,  7, 'uploaded_at', 'cleanup-image-metrics',         'dedicated_cron', 'weekly Sunday 03:00; t_f9a6fb63 plans 180d — stricter live window wins until that card lands'),
  ('public.translation_backfill_jobs',     7,  2, 'started_at',  'cleanup-translation-job-history','dedicated_cron', 'daily 05:00'),
  ('public.post_activity_logs',            7,  7, 'orphaned_at', 'purge-orphaned-activity-logs',  'dedicated_cron', 'orphan-stamped rows only (t_b7eb146e); daily 03:30; full-table window pending t_f9a6fb63 (365d)'),
  ('public.oauth_signup_context',          1,  1, 'captured_at', 'oauth-signup-context-prune',    'dedicated_cron', '1h TTL; every 15 min; monitor granularity is 1 day'),
  ('public.precomputed_feed_cells',      NULL,  0, NULL,          'cleanup-feed-cells',            'dedicated_cron', 'expiry + access-count compound; hourly enforcer, monitor skips')
ON CONFLICT (table_name) DO NOTHING;

-- Planned: windows settled by t_f9a6fb63 (cleanup_analytics_pii). Seeded so the
-- schedule is complete; enforcement='planned' keeps them out of the umbrella
-- job and the violation monitor until that card lands.
INSERT INTO public.retention_schedule
  (table_name, retention_days, grace_days, age_column, enforcer, enforcement, status, notes)
VALUES
  ('public.audit_logs',                  365,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.telegram_user_activity',     180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.user_activity_summary',      180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.views',                      180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.translation_usage_analytics',180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.user_events',                180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', 'partitioned; retention only, never drop the live writer'),
  ('public.campaign_recipients',        365,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.email_bounce_events',        365,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.admin_audit_log',            365,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.translation_analytics',      180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.forum_search_history',       180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.forum_reading_history',      180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.forum_reading_progress',     180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.email_delivery_log',         365,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.email_automation_queue',     365,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.forum_announcement_analytics',180, 7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.challenge_activities',       180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.forum_activities',           180,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL),
  ('public.mfa_verification_attempts',  365,  7, 'created_at', 'public.cleanup_analytics_pii (t_f9a6fb63)', 'planned', 'pending', NULL)
ON CONFLICT (table_name) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. Umbrella enforcement job.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_retention_schedule()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  r        record;
  v_fn     text;
  v_result text;
  v_rows   jsonb := '[]'::jsonb;
BEGIN
  FOR r IN
    SELECT table_name, enforcer
    FROM public.retention_schedule
    WHERE enforcement = 'umbrella_cron' AND status = 'active'
    ORDER BY table_name
  LOOP
    v_fn := r.enforcer;
    BEGIN
      IF to_regprocedure(v_fn || '()') IS NULL THEN
        v_rows := v_rows || jsonb_build_object(
          'enforcer', v_fn, 'table', r.table_name,
          'result', 'error', 'detail', 'enforcer function not found');
        CONTINUE;
      END IF;
      -- ::text so void/integer/jsonb enforcers all assign cleanly.
      EXECUTE format('SELECT %s()::text', v_fn) INTO v_result;
      v_rows := v_rows || jsonb_build_object(
        'enforcer', v_fn, 'table', r.table_name,
        'result', 'ok', 'detail', coalesce(v_result, 'void'));
    EXCEPTION WHEN others THEN
      v_rows := v_rows || jsonb_build_object(
        'enforcer', v_fn, 'table', r.table_name,
        'result', 'error', 'detail', SQLERRM);
    END;
  END LOOP;
  RETURN jsonb_build_object('enforcers_run', jsonb_array_length(v_rows), 'details', v_rows);
END;
$$;

COMMENT ON FUNCTION public.enforce_retention_schedule() IS
  'Retention schedule umbrella (t_17596f22): runs every active umbrella_cron '
  'enforcer from public.retention_schedule, one EXCEPTION guard per enforcer so '
  'a single failure cannot stop the sweep, and returns a jsonb summary that '
  'pg_cron records in cron.job_run_details. Scheduled daily via '
  'cron.schedule(''retention-schedule-enforcement'', ''0 4 * * *'', '
  'command SELECT public.enforce_retention_schedule()). '
  'Planned (t_f9a6fb63) and dedicated-cron rows are never re-run here.';

REVOKE ALL ON FUNCTION public.enforce_retention_schedule() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.enforce_retention_schedule() TO service_role;

-- ---------------------------------------------------------------------------
-- 4. Violation monitor — rows living past window + grace.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.retention_violations()
RETURNS TABLE (table_name text, overdue_rows bigint, window_days integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $$
DECLARE
  r       record;
  v_count bigint;
BEGIN
  FOR r IN
    -- Aliased: the OUT parameters (table_name, window_days) would otherwise
    -- shadow the registry columns and raise "column reference is ambiguous".
    SELECT rs.table_name AS reg_table, rs.age_column AS reg_age,
           rs.retention_days + rs.grace_days AS reg_window
    FROM public.retention_schedule rs
    WHERE rs.status = 'active'
      AND rs.enforcement IN ('umbrella_cron', 'dedicated_cron')
      AND rs.retention_days IS NOT NULL
      AND rs.age_column IS NOT NULL
    ORDER BY rs.table_name
  LOOP
    BEGIN
      EXECUTE format(
        'SELECT count(*) FROM %s WHERE %I < now() - make_interval(days => %s)',
        r.reg_table, r.reg_age, r.reg_window
      ) INTO v_count;
      IF v_count > 0 THEN
        table_name := r.reg_table;
        overdue_rows := v_count;
        window_days := r.reg_window;
        RETURN NEXT;
      END IF;
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name THEN
      -- Registry row points at a table/column/schema that does not exist in
      -- this database (e.g. a stubbed schema): skip rather than fail the
      -- monitor.
      CONTINUE;
    END;
  END LOOP;
END;
$$;

COMMENT ON FUNCTION public.retention_violations() IS
  'Retention violation monitor (t_17596f22): counts rows per active '
  'retention_schedule row whose age column is past retention_days + '
  'grace_days. Empty result = schedule healthy. The api-v1-alerts battery '
  'pages on a non-empty result via the retention_violation alert type. '
  'Service-role only.';

REVOKE ALL ON FUNCTION public.retention_violations() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retention_violations() TO service_role;

-- ---------------------------------------------------------------------------
-- 5. Alert-type vocabulary: add retention_violation (11 members) and restore
--    row_count_delta_anomaly, dropped by 20261218090000 when it re-declared
--    the closed set. The edge AlertType union emits both.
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
    'retention_violation'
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
    RAISE EXCEPTION 'metrics_alerts_alert_type_check missing after widen';
  END IF;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Schedule the umbrella job (idempotent by jobname, house pattern from
--    20261217121000: unschedule any existing job, then schedule once).
-- ---------------------------------------------------------------------------
DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'retention-schedule-enforcement' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;

SELECT cron.schedule('retention-schedule-enforcement', '0 4 * * *',
  $$ SELECT public.enforce_retention_schedule() $$);

COMMIT;

NOTIFY pgrst, 'reload schema';