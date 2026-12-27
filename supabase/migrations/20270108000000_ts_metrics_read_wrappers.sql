-- T&S snapshot reads: public service_role PostgREST wrappers (t_d9955ca2).
--
-- The metrics snapshot layer (metrics.community_health_weekly,
-- metrics.transparency_snapshots — 20261216040000 / 20261215120000) lives in
-- the `metrics` schema, which production PostgREST does not expose: the
-- serving host pins PGRST_DB_SCHEMAS=public,storage,graphql_public. The
-- foodshare-web admin T&S slice reads the FROZEN snapshot rows (not live
-- recompute — snapshots survive purges/erasures per 20261219130000) through
-- public wrappers.
--
-- Thin SECURITY INVOKER delegates mirroring 20261218060000 exactly: the
-- wrapper runs with the CALLER's privileges (service_role), so no new
-- privilege surface is created; anon/authenticated stay refused. Fully
-- qualified references + SET search_path = '' per the metrics-schema house
-- pattern. compute_community_health is deliberately NOT extended — its
-- schema_version-2 envelope is reserved (20261222000000 header; the T&S v2
-- block is a separate sibling card).

CREATE OR REPLACE FUNCTION public.get_community_health_weekly(p_limit integer DEFAULT 12)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
SELECT COALESCE(
  jsonb_agg(
    jsonb_build_object(
      'period_start', t.period_start,
      'period_end', t.period_end,
      'metrics', t.metrics,
      'generated_at', t.generated_at
    ) ORDER BY t.period_start DESC
  ),
  '[]'::jsonb
)
FROM (
  SELECT period_start, period_end, metrics, generated_at
  FROM metrics.community_health_weekly
  ORDER BY period_start DESC
  LIMIT p_limit
) t;
$$;

CREATE OR REPLACE FUNCTION public.get_latest_transparency_snapshot()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
SELECT jsonb_build_object(
  'period_start', t.period_start,
  'period_end', t.period_end,
  'metrics', t.metrics,
  'generated_at', t.generated_at
)
FROM (
  SELECT period_start, period_end, metrics, generated_at
  FROM metrics.transparency_snapshots
  ORDER BY period_start DESC
  LIMIT 1
) t;
$$;

COMMENT ON FUNCTION public.get_community_health_weekly(integer) IS 'PostgREST delegate for metrics.community_health_weekly snapshot reads (t_d9955ca2): jsonb array ordered period_start DESC, empty table yields [], service_role-only; the metrics schema is not in PGRST_DB_SCHEMAS on the serving host.';
COMMENT ON FUNCTION public.get_latest_transparency_snapshot() IS 'PostgREST delegate for the latest metrics.transparency_snapshots row (t_d9955ca2): same field shape, NULL when no snapshot exists, service_role-only.';

REVOKE ALL ON FUNCTION public.get_community_health_weekly(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_latest_transparency_snapshot() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_community_health_weekly(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.get_latest_transparency_snapshot() TO service_role;