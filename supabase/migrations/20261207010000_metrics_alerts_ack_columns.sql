-- `api-v1-alerts` writes alert history to `metrics.alerts`, and the baseline
-- already contains `public.acknowledge_alert(bigint, uuid)` and
-- `public.cleanup_old_metrics()`. Both name acknowledgement columns that the
-- 20261015 table migration did not create:
--
--   * acknowledge_alert sets acknowledged, acknowledged_by and acknowledged_at;
--   * cleanup_old_metrics deletes acknowledged rows older than 30 days.
--
-- Because the columns were missing, acknowledging an alert failed and the
-- cleanup function failed at its final delete. Adding the columns here makes the
-- existing functions correct without replacing their contract, and leaves
-- `metrics.alerts` service-role-only (RLS is enabled with no policies).
--
-- The columns are deliberately nullable except `acknowledged`: historical rows
-- have not been acknowledged, and a missing actor/timestamp must not invent one.
ALTER TABLE metrics.alerts
  ADD COLUMN IF NOT EXISTS acknowledged boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS acknowledged_by uuid,
  ADD COLUMN IF NOT EXISTS acknowledged_at timestamptz;

-- cleanup_old_metrics filters acknowledged rows by created_at. The existing
-- cooldown index is (alert_type, created_at); this one is the cleanup access
-- path and keeps the delete bounded as alert history grows.
CREATE INDEX IF NOT EXISTS idx_metrics_alerts_acknowledged_created
  ON metrics.alerts (acknowledged, created_at DESC);

COMMENT ON COLUMN metrics.alerts.acknowledged IS
  'Set by public.acknowledge_alert; cleanup_old_metrics deletes acknowledged rows older than 30 days';
COMMENT ON COLUMN metrics.alerts.acknowledged_by IS
  'Actor who acknowledged the alert, set by public.acknowledge_alert';
COMMENT ON COLUMN metrics.alerts.acknowledged_at IS
  'Time the alert was acknowledged, set by public.acknowledge_alert';

-- `cleanup_old_metrics` also still deletes from two legacy tables that the
-- self-hosted schema does not create: `metrics.circuit_breaker_events` has no
-- `created_at` here (the only shape is the oracle stand-in with `at`) and
-- `metrics.api_hourly_stats` has no `hour`. Nothing writes either table in this
-- estate, so the cleanup branches fail the whole function without retaining
-- anything useful. Retire those branches and keep retention on the tables that
-- really exist: api_requests, health_checks and alerts. CREATE OR REPLACE keeps
-- the function's owner, SECURITY DEFINER, search_path and grants.
CREATE OR REPLACE FUNCTION public.cleanup_old_metrics() RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
    v_deleted INT := 0;
    v_count INT;
BEGIN
    DELETE FROM metrics.api_requests WHERE created_at < now() - interval '7 days';
    GET DIAGNOSTICS v_count = ROW_COUNT; v_deleted := v_deleted + v_count;

    DELETE FROM metrics.health_checks WHERE created_at < now() - interval '7 days';
    GET DIAGNOSTICS v_count = ROW_COUNT; v_deleted := v_deleted + v_count;

    DELETE FROM metrics.alerts WHERE acknowledged = true AND created_at < now() - interval '30 days';
    GET DIAGNOSTICS v_count = ROW_COUNT; v_deleted := v_deleted + v_count;

    RETURN v_deleted;
END;
$$;

COMMENT ON FUNCTION public.cleanup_old_metrics() IS
  'Removes old metrics data from the self-hosted api_requests, health_checks and acknowledged alerts tables';

-- The repair is only complete when the shape the two baseline functions read
-- actually exists. Fail the migration transaction loudly if a future reorder
-- removes any of the columns again.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'metrics'
      AND table_name = 'alerts'
      AND column_name = 'acknowledged'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'metrics'
      AND table_name = 'alerts'
      AND column_name = 'acknowledged_by'
  ) OR NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'metrics'
      AND table_name = 'alerts'
      AND column_name = 'acknowledged_at'
  ) THEN
    RAISE EXCEPTION 'metrics.alerts acknowledgement columns were not created';
  END IF;
END $$;
