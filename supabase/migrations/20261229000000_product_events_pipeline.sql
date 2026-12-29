-- t_49785177: typed, versioned product-analytics event pipeline.
--
-- Acceptance: typed event schema with version; events validated at ingestion;
-- feeds dashboard; no PII in events without DPA note.
--
-- Design (per the DPA constraints in docs/ANALYTICS_PII_REVIEW_2026-12-17.md,
-- F-5 gate):
--   1. The clean event shape is modelled on metrics.api_requests — endpoint-
--      level columns, trace_id correlation, ZERO user identifiers. There is no
--      user_id column here by construction: the pipeline cannot carry PII even
--      if a client tries, which satisfies "no PII in events without DPA note"
--      for this surface without needing a new DPA line. The caller's identity
--      is used for ingestion authz at the edge only and is never stored.
--   2. event_data content rules (F-5: "content rules, not just a column
--      list") are enforced at ingestion in
--      supabase/functions/api-v1-metrics/lib/event-registry.ts: closed event-
--      type set, per-type allowed scalar keys, global PII deny-list bound to
--      the DPA doc's retained-identifier tabulation (profile uuid, telegram
--      id, email, ip/ua), size caps. This migration pins the table shape;
--      supabase/contracts/product_events.v1.json pins it as a versioned,
--      checker-gated contract.
--   3. Version: schema_version is stamped server-side from the registry's
--      PRODUCT_EVENT_SCHEMA_VERSION (clients cannot forge it). Future breaking
--      changes land as registry v2 + product_events.v2.json; historical rows
--      keep the version that wrote them.
--
-- Writes: the service-role client behind getSupabaseClient() only (RLS on, no
-- policies — nothing in this schema is a user-facing read; same containment as
-- metrics.api_requests). Reads: public.get_product_event_summary, admin-guarded,
-- for the foodshare-web admin analytics dashboard.

CREATE TABLE IF NOT EXISTS metrics.product_events (
  id              bigserial PRIMARY KEY,
  event_type      text        NOT NULL,
  schema_version  integer     NOT NULL,
  event_data      jsonb       NOT NULL DEFAULT '{}'::jsonb,
  app_platform    text,
  app_version     text,
  trace_id        text,
  created_at      timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE metrics.product_events IS
  'Typed product-analytics events (t_49785177). Clean metrics.api_requests shape: '
  'no user identifiers by construction (PII/DPA gate). event_data content rules '
  '(closed event-type set, per-type scalar allow-list, PII deny-list) are '
  'enforced at ingestion in api-v1-metrics/lib/event-registry.ts; schema_version '
  'is stamped server-side from the registry. Retention: 90d via '
  'public.cleanup_old_product_events (retention_schedule umbrella).';

-- The indexes are the dashboard query and the retention sweep. Both ask for a
-- created_at window, so the timestamp column is indexed descending. The table
-- is new, so the indexes are built inside the same transaction that creates it
-- (repository rule 6 says CONCURRENTLY, but a build on a table that does not
-- exist yet cannot be concurrent — metrics.api_requests precedent,
-- 20261107000000).
CREATE INDEX IF NOT EXISTS idx_product_events_type_created
  ON metrics.product_events (event_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_product_events_created
  ON metrics.product_events (created_at DESC);

-- RLS on, no policies: service_role bypasses RLS and writes through the
-- record_product_event RPC below; anon/authenticated get neither the schema
-- usage nor any table privilege (20261207020000 default privileges cover
-- future metrics tables created by the migration owner).
ALTER TABLE metrics.product_events ENABLE ROW LEVEL SECURITY;

-- Fail loud if the service-role grant lane ever stops covering new metrics
-- tables (the 20261207020000 outage shape: writes caught by try/catch, every
-- event silently dropped).
DO $$
BEGIN
  IF NOT has_table_privilege('service_role', 'metrics.product_events', 'INSERT') THEN
    RAISE EXCEPTION 'service_role lost INSERT on metrics.product_events — '
      'the 20261207020000 default-privileges lane is broken';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- Write path: one row per validated event. The edge handler (api-v1-metrics)
-- validates against the typed registry BEFORE calling this RPC; the RPC only
-- inserts, like public.record_request. SECURITY DEFINER + empty search_path +
-- fully qualified names (house pattern).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_product_event(
  p_event_type     text,
  p_schema_version integer,
  p_event_data     jsonb    DEFAULT '{}'::jsonb,
  p_app_platform   text     DEFAULT NULL,
  p_app_version    text     DEFAULT NULL,
  p_trace_id       text     DEFAULT NULL
) RETURNS bigint
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
AS $$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO metrics.product_events
    (event_type, schema_version, event_data, app_platform, app_version, trace_id)
  VALUES
    (p_event_type, p_schema_version, p_event_data, p_app_platform, p_app_version, p_trace_id)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;

COMMENT ON FUNCTION public.record_product_event(text, integer, jsonb, text, text, text) IS
  'Inserts one validated product-analytics event (t_49785177) and returns its id. '
  'Validation lives at ingestion (api-v1-metrics event registry); this function '
  'only writes. Service-role only — REVOKEd from PUBLIC/anon/authenticated.';

REVOKE ALL ON FUNCTION public.record_product_event(text, integer, jsonb, text, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_product_event(text, integer, jsonb, text, text, text)
  TO service_role;

-- ---------------------------------------------------------------------------
-- Read path: the dashboard feed. Admin-guarded aggregate summary — counts per
-- event type plus a daily series over the window. SECURITY INVOKER would need
-- table-level SELECT the admin dashboard does not have; SECURITY DEFINER with
-- an explicit is_admin() guard is the estate's admin-RPC idiom.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_product_event_summary(p_days integer DEFAULT 7)
RETURNS jsonb
    LANGUAGE plpgsql
    STABLE
    SECURITY DEFINER
    SET search_path TO ''
AS $$
DECLARE
  v_days integer := greatest(1, least(coalesce(p_days, 7), 90));
  v_result jsonb;
BEGIN
  IF NOT public.is_admin() THEN
    RAISE EXCEPTION 'admin role required'
      USING ERRCODE = '42501';
  END IF;

  SELECT jsonb_build_object(
    'window_days', v_days,
    'total', coalesce(sum(cnt), 0),
    'by_type', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('event_type', t.event_type, 'count', t.cnt)
                        ORDER BY t.cnt DESC, t.event_type)
       FROM (SELECT event_type, count(*) AS cnt
             FROM metrics.product_events
             WHERE created_at >= now() - make_interval(days => v_days)
             GROUP BY event_type) t),
      '[]'::jsonb),
    'daily', coalesce(
      (SELECT jsonb_agg(jsonb_build_object('date', d.day, 'count', d.cnt)
                        ORDER BY d.day)
       FROM (SELECT created_at::date AS day, count(*) AS cnt
             FROM metrics.product_events
             WHERE created_at >= now() - make_interval(days => v_days)
             GROUP BY created_at::date) d),
      '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$$;

COMMENT ON FUNCTION public.get_product_event_summary(integer) IS
  'Admin-guarded aggregate summary of metrics.product_events for the foodshare-web '
  'admin analytics dashboard (t_49785177): {window_days, total, by_type[], daily[]}. '
  'Raises 42501 for non-admin callers. Window clamped to 1..90 days.';

REVOKE ALL ON FUNCTION public.get_product_event_summary(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_product_event_summary(integer) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Retention: 90 days (behavioural family, per the DPA doc's retention
-- tabulation; the clean shape carries no identifiers, so this is a data-
-- hygiene window, not a PII obligation). Dedicated enforcer + umbrella row so
-- the existing daily retention-schedule-enforcement job and the violation
-- monitor cover it (house pattern, 20261219130000).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cleanup_old_product_events() RETURNS integer
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
AS $$
DECLARE
  v_count INT;
BEGIN
  DELETE FROM metrics.product_events WHERE created_at < now() - interval '90 days';
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

COMMENT ON FUNCTION public.cleanup_old_product_events() IS
  'Deletes metrics.product_events rows older than 90 days (t_49785177). '
  'Runs under the daily retention-schedule-enforcement umbrella job.';

REVOKE ALL ON FUNCTION public.cleanup_old_product_events() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_old_product_events() TO service_role;

INSERT INTO public.retention_schedule
  (table_name, retention_days, grace_days, age_column, enforcer, enforcement, notes)
VALUES
  ('metrics.product_events', 90, 7, 'created_at', 'public.cleanup_old_product_events', 'umbrella_cron',
   'typed product-analytics events (t_49785177); no PII by construction — data-hygiene window')
ON CONFLICT (table_name) DO NOTHING;