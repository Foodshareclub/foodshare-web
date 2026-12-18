-- Row-count delta anomaly detection (t_45aadfc3).
--
-- A sudden jump or drop in a core table's row count is the signature of a
-- runaway write loop, a broken backfill, or an accidental mass delete. The
-- estate's alert lane (api-v1-alerts, 5-minute cron) had no visibility into
-- row counts at all: the December posting outage shape (writes failing or
-- duplicating at volume) could run unseen between manual checks.
--
-- Shape, following the house patterns:
--   * Sampling is pure SQL (pg_cron -> capture_row_count_snapshots), per
--     AGENTS.md rule 16: housekeeping jobs that do not post to an edge
--     function stay pg_cron-direct. One snapshot row per watched table per
--     tick; 7-day retention pruned inside the same function.
--   * Detection rides the existing api-v1-alerts check runner (the 8th
--     check), so notifications, cooldowns, and the alert history come from
--     the delivery chain t_9d3ab65f rebuilt — no new edge-function schedule.
--   * Reads go through public-schema SECURITY DEFINER RPCs, not the metrics
--     schema directly: the prod PostgREST exposure (PGRST_DB_SCHEMAS) is
--     pinned to public,storage,graphql_public, so a direct metrics read
--     would fail with PGRST106 exactly like logAlerts did before
--     20261216030000 moved it behind log_alerts/recent_alert_types.
--   * metrics.alerts gains a ninth alert_type member. The CHECK is the
--     contract 20261015000000 states ("the two closed sets the code already
--     declares"), so it is widened here in the same migration that adds the
--     producer — the 20261216030000 shape, because a batch insert containing
--     an unrepresentable type fails the whole atomic batch.
--   * Deploy-window correlation lives in metrics.deploy_windows: deploy.sh
--     records a window around the migrate stage (best-effort; a failed
--     write must never fail a deploy), and the edge check suppresses any
--     delta that overlaps an open/recent window. Migrations legitimately
--     move row counts (backfills, cleanup, idempotency collapses), so an
--     uncorrelated delta inside a deploy window is a false positive by
--     construction. A window left open by a crashed deploy is treated as
--     active for at most 2 hours by recent_deploy_windows — a deploy stage
--     takes minutes, and suppression must not outlive the deploy.
--
-- Watched tables are the data-contract domains (supabase/contracts,
-- t_a0b93cbb): posts, profiles, post_reports, post_activity_logs,
-- user_notifications. listing_enrich_queue is deliberately absent — it
-- already has its own depth check (enrich_queue_pending_high, t_7aa958e6)
-- and a second monitor on the same table would double-alert.

-- ── 1. Snapshot + deploy-window tables ──────────────────────────────────
CREATE SCHEMA IF NOT EXISTS metrics;

CREATE TABLE IF NOT EXISTS metrics.row_count_snapshots (
  id           bigserial PRIMARY KEY,
  table_name   text        NOT NULL,
  row_count    bigint      NOT NULL,
  captured_at  timestamptz NOT NULL DEFAULT now()
);

-- The delta read asks for the recent samples of one table, newest first:
-- leading column table_name, then captured_at DESC — the order the window
-- scan wants.
CREATE INDEX IF NOT EXISTS idx_row_count_snapshots_table_captured
  ON metrics.row_count_snapshots (table_name, captured_at DESC);

CREATE TABLE IF NOT EXISTS metrics.deploy_windows (
  id          bigserial PRIMARY KEY,
  started_at  timestamptz NOT NULL DEFAULT now(),
  ended_at    timestamptz,
  note        text
);

CREATE INDEX IF NOT EXISTS idx_deploy_windows_started
  ON metrics.deploy_windows (started_at DESC);

-- RLS on with no policies, the metrics.alerts shape (20261015000000):
-- nothing here is a user-facing read, and a policy exposing snapshot
-- history would publish the estate's table-size profile. service_role keeps
-- access via the schema-wide grants and the default privileges
-- 20261207020000 set for future metrics tables; anon/authenticated get
-- nothing.
ALTER TABLE metrics.row_count_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE metrics.deploy_windows ENABLE ROW LEVEL SECURITY;

-- ── 2. The sampler (pg_cron-direct housekeeping) ────────────────────────
CREATE OR REPLACE FUNCTION public.capture_row_count_snapshots()
RETURNS bigint
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_inserted bigint;
  v_pruned   bigint;
BEGIN
  -- count(*) per watched table: exact, not n_live_tup (the planner's
  -- estimate lags and drifts — an anomaly detector must not alert on
  -- statistics refresh). The tables are the data-contract domains; the
  -- list is explicit SQL so a future contract table is an obvious edit.
  WITH counts(table_name, row_count) AS (
    VALUES
      ('posts',              (SELECT count(*) FROM public.posts)),
      ('profiles',           (SELECT count(*) FROM public.profiles)),
      ('post_reports',       (SELECT count(*) FROM public.post_reports)),
      ('post_activity_logs', (SELECT count(*) FROM public.post_activity_logs)),
      ('user_notifications', (SELECT count(*) FROM public.user_notifications))
  )
  INSERT INTO metrics.row_count_snapshots (table_name, row_count)
  SELECT table_name, row_count FROM counts;
  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  -- 7-day retention: the delta check reads a 15-minute window; the extra
  -- history is for operator forensics ("when did this start"), and five
  -- tables x 288 ticks/day x 7 days stays under 10k rows.
  DELETE FROM metrics.row_count_snapshots
  WHERE captured_at < now() - interval '7 days';
  GET DIAGNOSTICS v_pruned = ROW_COUNT;

  -- The inserted count is the audit value: cron.job_run_details records it
  -- per tick, so a sampler that silently stops inserting is visible there.
  RETURN v_inserted;
END;
$$;

COMMENT ON FUNCTION public.capture_row_count_snapshots() IS
  'Row-count sampler for the delta anomaly check (t_45aadfc3). pg_cron job row-count-snapshot-capture, */5 * * * *; returns rows inserted.';

-- ── 3. The reads the edge check uses (public schema, service-role) ──────
-- Latest-vs-previous consecutive pair per watched table, both samples
-- inside the window. lag() over the partition gives the pair; rn=1 keeps
-- only the newest pair per table, so the caller gets one row per table.
CREATE OR REPLACE FUNCTION public.row_count_snapshot_deltas(p_window_minutes integer)
RETURNS TABLE (
  table_name           text,
  current_count        bigint,
  previous_count       bigint,
  delta                bigint,
  current_captured_at  timestamptz,
  previous_captured_at timestamptz
)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT table_name, current_count, previous_count,
         current_count - previous_count,
         current_captured_at, previous_captured_at
  FROM (
    SELECT table_name, row_count AS current_count, prev_count AS previous_count,
           captured_at AS current_captured_at, prev_at AS previous_captured_at,
           row_number() OVER (PARTITION BY table_name ORDER BY captured_at DESC) AS rn
    FROM (
      SELECT table_name, row_count, captured_at,
             lag(row_count) OVER (PARTITION BY table_name ORDER BY captured_at) AS prev_count,
             lag(captured_at) OVER (PARTITION BY table_name ORDER BY captured_at) AS prev_at
      FROM metrics.row_count_snapshots
      WHERE captured_at >= now() - make_interval(mins => p_window_minutes)
    ) paired
    WHERE prev_count IS NOT NULL
  ) latest
  WHERE rn = 1;
$$;

COMMENT ON FUNCTION public.row_count_snapshot_deltas(integer) IS
  'Latest-vs-previous row-count delta per watched table within the window (t_45aadfc3). One row per table with at least two samples; service-role read for api-v1-alerts.';

-- Overlap semantics: a window [started_at, ended_at] overlaps
-- [p_since, now] iff it started by now and has not ended before p_since.
-- An unclosed window (crashed deploy, or the deploy still running) counts
-- as open, but only for 2 hours from its start — a deploy stage takes
-- minutes, and a window left open by a crash must not suppress the check
-- forever.
CREATE OR REPLACE FUNCTION public.recent_deploy_windows(p_since timestamptz)
RETURNS TABLE (started_at timestamptz, ended_at timestamptz, note text)
    LANGUAGE sql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT started_at, ended_at, note
  FROM metrics.deploy_windows
  WHERE started_at <= now()
    AND (ended_at IS NULL OR ended_at >= p_since)
    AND (ended_at IS NOT NULL OR started_at >= now() - interval '2 hours');
$$;

COMMENT ON FUNCTION public.recent_deploy_windows(timestamptz) IS
  'Deploy windows overlapping [p_since, now] (t_45aadfc3). Unclosed windows count as open for at most 2 hours from start; service-role read for api-v1-alerts.';

REVOKE EXECUTE ON FUNCTION public.capture_row_count_snapshots() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.row_count_snapshot_deltas(integer) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.recent_deploy_windows(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.capture_row_count_snapshots() TO service_role;
GRANT EXECUTE ON FUNCTION public.row_count_snapshot_deltas(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.recent_deploy_windows(timestamptz) TO service_role;

-- ── 4. Widen the alert_type closed set to nine members ──────────────────
ALTER TABLE metrics.alerts DROP CONSTRAINT IF EXISTS metrics_alerts_alert_type_check;
ALTER TABLE metrics.alerts
  ADD CONSTRAINT metrics_alerts_alert_type_check
  CHECK (alert_type IN (
    'error_rate_high',
    'latency_high',
    'circuit_breaker_open',
    'login_spike',
    'vault_failures',
    'connection_pool_exhaustion',
    'service_unhealthy',
    'enrich_queue_pending_high',
    'row_count_delta_anomaly'
  ));

-- ── 5. The 5-minute trigger, idempotent by jobname ──────────────────────
DO $$
DECLARE jid bigint;
BEGIN
  FOR jid IN SELECT jobid FROM cron.job WHERE jobname = 'row-count-snapshot-capture' LOOP
    PERFORM cron.unschedule(jid);
  END LOOP;
END $$;

SELECT cron.schedule('row-count-snapshot-capture', '*/5 * * * *',
  $$ SELECT public.capture_row_count_snapshots() $$);

-- ── 6. Verify ────────────────────────────────────────────────────────────
DO $$
DECLARE bad int;
BEGIN
  SELECT count(*) INTO bad
  FROM pg_constraint
  WHERE conrelid = 'metrics.alerts'::regclass
    AND conname = 'metrics_alerts_alert_type_check'
    AND pg_get_constraintdef(oid) LIKE '%row_count_delta_anomaly%';

  IF bad <> 1 THEN
    RAISE EXCEPTION 'metrics.alerts alert_type CHECK was not widened to nine members';
  END IF;

  SELECT count(*) INTO bad
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.proname IN ('capture_row_count_snapshots', 'row_count_snapshot_deltas', 'recent_deploy_windows');

  IF bad <> 3 THEN
    RAISE EXCEPTION 'row-count anomaly functions were not created (found % of 3)', bad;
  END IF;

  SELECT count(*) INTO bad
  FROM cron.job
  WHERE jobname = 'row-count-snapshot-capture'
    AND active;

  IF bad <> 1 THEN
    RAISE EXCEPTION 'row-count-snapshot-capture cron job is not scheduled and active';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'metrics' AND table_name = 'row_count_snapshots'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'metrics' AND table_name = 'deploy_windows'
  ) THEN
    RAISE EXCEPTION 'metrics.row_count_snapshots or metrics.deploy_windows was not created';
  END IF;
END $$;