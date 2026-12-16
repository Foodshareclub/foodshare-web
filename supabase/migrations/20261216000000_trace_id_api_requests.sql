-- Trace-id correlation into the per-request DB record (t_7e384950).
--
-- Every request served through the shared handler factory already lands one
-- row in metrics.api_requests via public.record_request. Adding a trace_id
-- column makes that row queryable by the same W3C trace id the edge logs
-- carry, so one trace id spans web -> edge -> DB.
--
-- Additive only: the column is nullable, the new RPC parameter has a
-- DEFAULT, and the old call shape keeps working.

ALTER TABLE metrics.api_requests
  ADD COLUMN IF NOT EXISTS trace_id text;

COMMENT ON COLUMN metrics.api_requests.trace_id IS
  'W3C trace id (32 lowercase hex) of the edge request that produced this row; NULL when the writer had no request context.';

CREATE INDEX IF NOT EXISTS api_requests_trace_id_idx
  ON metrics.api_requests (trace_id);

-- Redefine record_request with a trailing optional trace id. DROP first so
-- the old signature does not linger as an overload: callers pass named
-- arguments, and the new parameter defaults to NULL.
DROP FUNCTION IF EXISTS public.record_request(
  p_endpoint text, p_method text, p_response_time_ms integer,
  p_app_platform text, p_app_version text, p_cache_hit boolean,
  p_status_code integer, p_error_type text, p_request_size integer,
  p_response_size integer
);

CREATE OR REPLACE FUNCTION public.record_request(
  p_endpoint text,
  p_method text,
  p_response_time_ms integer,
  p_app_platform text,
  p_app_version text,
  p_cache_hit boolean DEFAULT false,
  p_status_code integer DEFAULT NULL::integer,
  p_error_type text DEFAULT NULL::text,
  p_request_size integer DEFAULT NULL::integer,
  p_response_size integer DEFAULT NULL::integer,
  p_trace_id text DEFAULT NULL::text
) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    INSERT INTO metrics.api_requests (
        endpoint, method, response_time_ms, app_platform, app_version,
        cache_hit, status_code, error_type, request_size_bytes,
        response_size_bytes, trace_id
    ) VALUES (
        p_endpoint, p_method, p_response_time_ms, p_app_platform,
        p_app_version, p_cache_hit, p_status_code, p_error_type,
        p_request_size, p_response_size, p_trace_id
    );
END;
$$;

COMMENT ON FUNCTION public.record_request(
  p_endpoint text, p_method text, p_response_time_ms integer,
  p_app_platform text, p_app_version text, p_cache_hit boolean,
  p_status_code integer, p_error_type text, p_request_size integer,
  p_response_size integer, p_trace_id text
) IS 'Records an API request metric from the edge, with the W3C trace id when request context exists';

-- Keep the house grant shape: service_role reaches it via the schema-wide
-- grant; revoke nothing new here because no client role should write this
-- table directly (the baseline already denies it).
