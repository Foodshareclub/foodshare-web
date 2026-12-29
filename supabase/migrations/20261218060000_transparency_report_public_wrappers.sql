-- DSA transparency-report: public PostgREST wrappers (t_c0f27970).
--
-- The metrics layer (20261215120000) lives in the `metrics` schema, which
-- production PostgREST does NOT expose: the serving host's .env pins
-- PGRST_DB_SCHEMAS=public,storage,graphql_public (overriding the compose
-- default that includes metrics). The report generator
-- (scripts/generate-transparency-report.ts) calls the RPCs unqualified over
-- PostgREST, so it needs public-schema entry points — the estate's
-- established pattern for metrics access through PostgREST (get_error_rate,
-- baseline migration).
--
-- Thin SECURITY INVOKER delegates: the wrapper runs with the CALLER's
-- privileges (service_role, which holds EXECUTE on the metrics functions),
-- so no new privilege surface is created and anon/authenticated stay
-- refused exactly as on the metrics functions (contract block 5 asserts
-- the shape). Fully qualified references + search_path='' per the
-- metrics-schema house pattern.

CREATE OR REPLACE FUNCTION public.compute_transparency_report(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
SELECT metrics.compute_transparency_report(p_start, p_end);
$$;

CREATE OR REPLACE FUNCTION public.record_transparency_snapshot(p_start timestamptz, p_end timestamptz)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
SELECT metrics.record_transparency_snapshot(p_start, p_end);
$$;

COMMENT ON FUNCTION public.compute_transparency_report(timestamptz, timestamptz) IS 'PostgREST delegate for metrics.compute_transparency_report (t_c0f27970): same output, same service_role-only access; the metrics schema is not in PGRST_DB_SCHEMAS on the serving host.';
COMMENT ON FUNCTION public.record_transparency_snapshot(timestamptz, timestamptz) IS 'PostgREST delegate for metrics.record_transparency_snapshot (t_c0f27970): compute + idempotent snapshot upsert for one window, service_role-only.';

REVOKE ALL ON FUNCTION public.compute_transparency_report(timestamptz, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_transparency_snapshot(timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.compute_transparency_report(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_transparency_snapshot(timestamptz, timestamptz) TO service_role;