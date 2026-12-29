-- Restore the configuration read by the live compatibility RPC. The prior
-- values were dropped; an unconfigured platform must stay supported.
ALTER TABLE public.app_version_requirements
  ADD COLUMN IF NOT EXISTS min_version text,
  ADD COLUMN IF NOT EXISTS recommended_version text,
  ADD COLUMN IF NOT EXISTS force_update_message text,
  ADD COLUMN IF NOT EXISTS soft_update_message text;

CREATE OR REPLACE FUNCTION public.check_client_compatibility(p_platform text, p_version text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO public, pg_temp
AS $$
DECLARE
  requirement public.app_version_requirements%ROWTYPE;
  current_parts numeric[];
  minimum_parts numeric[];
  recommended_parts numeric[];
  supported boolean;
  needs_update boolean;
BEGIN
  SELECT * INTO requirement FROM public.app_version_requirements
    WHERE platform = p_platform;

  -- Store releases use three numeric components. Keep accepting build metadata
  -- from clients and avoid forcing an upgrade from an unparseable version.
  current_parts := string_to_array(substring(p_version FROM '^([0-9]+\.[0-9]+\.[0-9]+)(?:[-+].*)?$'), '.')::numeric[];
  minimum_parts := string_to_array(substring(requirement.min_version FROM '^([0-9]+\.[0-9]+\.[0-9]+)$'), '.')::numeric[];
  recommended_parts := string_to_array(substring(requirement.recommended_version FROM '^([0-9]+\.[0-9]+\.[0-9]+)$'), '.')::numeric[];
  supported := COALESCE(current_parts >= minimum_parts, true);
  needs_update := COALESCE(current_parts < recommended_parts, false);

  RETURN jsonb_build_object(
    'success', true,
    'supported', supported,
    'needsUpdate', needs_update,
    'forceUpdate', NOT supported,
    'currentVersion', p_version,
    'minVersion', requirement.min_version,
    'recommendedVersion', requirement.recommended_version,
    'message', CASE
      WHEN NOT supported THEN requirement.force_update_message
      WHEN needs_update THEN requirement.soft_update_message
    END,
    'meta', jsonb_build_object('timestamp', now())
  );
END;
$$;

-- Cleanup has no orphan-discovery RPC. Recompression calls the user-only
-- upload route with a service token. Keep both schedules paused until their
-- storage safety and end-to-end authorization have been verified.
DO $$
DECLARE job_id bigint;
BEGIN
  FOR job_id IN SELECT jobid FROM cron.job
    WHERE active AND jobname IN ('cleanup-orphan-images', 'recompress-old-images')
  LOOP
    PERFORM cron.unschedule(job_id);
  END LOOP;
END;
$$;

-- Availability pages on server failures. The existing request metrics RPC
-- continues to report all HTTP errors for dashboards and diagnosis.
CREATE OR REPLACE FUNCTION public.get_server_error_rate(p_minutes integer DEFAULT 5)
RETURNS TABLE(total_requests bigint, error_count bigint, error_rate numeric)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO pg_catalog, pg_temp
AS $$
  SELECT count(*),
         count(*) FILTER (WHERE status_code BETWEEN 500 AND 599),
         COALESCE(round(100.0 * count(*) FILTER (WHERE status_code BETWEEN 500 AND 599)
           / NULLIF(count(*), 0), 2), 0)
  FROM metrics.api_requests
  WHERE created_at > now() - make_interval(mins => p_minutes)
    AND status_code BETWEEN 100 AND 599;
$$;

REVOKE ALL ON FUNCTION public.get_server_error_rate(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_server_error_rate(integer) TO service_role;
